import { env } from 'cloudflare:workers';
import { REST } from '@discordjs/rest';
import { createScheduledController, reset, SELF } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';

const channelId = '1299401233215524914';
const otherChannelId = '1299702037252018236';
const messageId = '1299402561157206159';
const attachmentId = '1299402561157206160';
const testEnv = { ...env, DISCORD_BOT_TOKEN: 'test-token' };

beforeEach(async () => {
	await env.PROGRESS.exec('CREATE TABLE backup_state (channel_id TEXT PRIMARY KEY, last_message_id TEXT)');
});

afterEach(async () => {
	vi.restoreAllMocks();
	await reset();
});

async function addChannel(id = channelId) {
	await env.PROGRESS.prepare('INSERT INTO backup_state (channel_id, last_message_id) VALUES (?, ?)').bind(id, '0').run();
}

function mockDiscord(downloadStatus = 200) {
	vi.spyOn(REST.prototype, 'get').mockImplementation(async (route, options) => {
		const id = route.split('/')[2];
		if (route.endsWith('/messages')) {
			expect(options?.query?.get('after')).toBe('0');
			return [
				{
					id: messageId,
					channel_id: id,
					attachments: [
						{
							id: attachmentId,
							filename: 'image.png',
							content_type: 'image/png',
							url: `https://cdn.discordapp.com/attachments/${id}/image.png`,
						},
					],
				},
			];
		}
		return { id, name: 'test-channel', type: 0 };
	});
	return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
		const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
		if (url.hostname === 'cdn.discordapp.com') {
			return new Response('image bytes', {
				status: url.pathname.includes(channelId) ? downloadStatus : 200,
				headers: { 'content-type': 'image/png' },
			});
		}
		throw new Error(`Unexpected request to ${url.hostname}`);
	});
}

describe('Discord attachment backup worker', () => {
	it('serves HTTP health checks without starting a backup', async () => {
		const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('HTTP must not call Discord'));
		const response = await SELF.fetch('https://example.com');
		expect(response.status).toBe(200);
		expect(await response.text()).toContain('scheduled every 10 minutes');
		expect(fetch).not.toHaveBeenCalled();
	});

	it('runs the scheduled handler, saves an image to R2, and advances D1 progress', async () => {
		await addChannel();
		mockDiscord();
		await worker.scheduled(createScheduledController({ cron: '*/10 * * * *' }), testEnv);
		const object = await env.BUCKET.get(`${channelId}/${messageId}/${attachmentId}-image.png`);
		expect(await object?.text()).toBe('image bytes');
		expect(object?.httpMetadata?.contentType).toBe('image/png');
		expect(await env.PROGRESS.prepare('SELECT last_message_id FROM backup_state WHERE channel_id = ?').bind(channelId).first('last_message_id')).toBe(messageId);
	});

	it('retains failed progress and continues backing up other channels', async () => {
		await addChannel();
		await addChannel(otherChannelId);
		mockDiscord(503);
		await expect(worker.scheduled(createScheduledController(), testEnv)).rejects.toThrow('Backup failed for 1 channel(s)');
		expect(await env.PROGRESS.prepare('SELECT last_message_id FROM backup_state WHERE channel_id = ?').bind(channelId).first('last_message_id')).toBe('0');
		expect(await env.PROGRESS.prepare('SELECT last_message_id FROM backup_state WHERE channel_id = ?').bind(otherChannelId).first('last_message_id')).toBe(messageId);
		expect(await env.BUCKET.get(`${channelId}/${messageId}/${attachmentId}-image.png`)).toBeNull();
		expect(await env.BUCKET.get(`${otherChannelId}/${messageId}/${attachmentId}-image.png`)).not.toBeNull();
	});
});
