import { REST } from '@discordjs/rest';
import { Routes } from 'discord-api-types/rest/v10';
import type { APIAttachment, APIChannel, APIMessage } from 'discord-api-types/v10';

interface Progress {
	channel_id: string;
	last_message_id: string | null;
}

const backup = async (env: Env) => {
	const start = new Date();
	console.log(`backup start ${start}`);
	const discord = new REST({
		version: '10',
		// A client lives for one scheduled run, so it needs no background sweepers.
		hashSweepInterval: 0,
		handlerSweepInterval: 0,
	}).setToken(env.DISCORD_BOT_TOKEN);

	const progress = await getProgress(env);
	const failedChannels: string[] = [];
	for (const prog of progress) {
		try {
			await backupChannel(discord, prog, env);
		} catch (error) {
			failedChannels.push(prog.channel_id);
			const message = error instanceof Error ? error.message : 'Unknown error';
			console.error({
				event: 'backup.channel_failed',
				channelId: prog.channel_id,
				error: message.replaceAll(env.DISCORD_BOT_TOKEN, '[redacted]'),
			});
		}
	}
	const end = new Date();
	const duration = Math.floor((end.getTime() - start.getTime()) / 1000);
	console.log(`backup end ${end}, job time = ${duration}`);
	if (failedChannels.length > 0) {
		throw new Error(`Backup failed for ${failedChannels.length} channel(s): ${failedChannels.join(', ')}`);
	}
};

const getProgress = async (env: Env) => {
	const results = await env.PROGRESS.prepare('select channel_id, last_message_id from backup_state').all<Progress>();
	return results.results;
};

const backupChannel = async (discord: REST, prog: Progress, env: Env) => {
	const channel = (await discord.get(Routes.channel(prog.channel_id))) as APIChannel;
	console.log(`start backup job in ${channel.name}[${channel.id}]`);

	const messages = (await discord.get(Routes.channelMessages(prog.channel_id), {
		query: new URLSearchParams({
			after: prog.last_message_id ?? '0',
			limit: '1',
		}),
	})) as APIMessage[];

	for (const message of messages) {
		for (const attachment of message.attachments) {
			await backupAttachment(env, prog.channel_id, message, attachment);
		}
		await env.PROGRESS.prepare('update backup_state set last_message_id = ? where channel_id = ?')
			.bind(message.id, prog.channel_id)
			.run();
	}
};

async function backupAttachment(env: Env, channelId: string, message: APIMessage, attachment: APIAttachment) {
	// 画像だけ
	if (!attachment.content_type?.startsWith('image/')) {
		return;
	}

	const response = await fetch(attachment.url);

	if (!response.ok) {
		throw new Error(`Failed to download attachment: ${response.status} ${response.statusText}`);
	}

	if (!response.body) {
		throw new Error('Attachment response has no body');
	}
	const key = `${channelId}/${message.id}/${attachment.id}-${attachment.filename}`;
	const contentType = response.headers.get('content-type') ?? attachment.content_type ?? 'application/octet-stream';
	return env.BUCKET.put(key, response.body, {
		httpMetadata: {
			contentType,
		},

		customMetadata: {
			discordChannelId: channelId,
			discordMessageId: message.id,
			discordAttachmentId: attachment.id,
			originalFilename: attachment.filename,
		},
	});
}

export { backup };
