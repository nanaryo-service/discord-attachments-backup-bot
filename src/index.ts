import { backup } from './backup';

export default {
	async scheduled(_controller, env): Promise<void> {
		await backup(env);
	},

	async fetch(): Promise<Response> {
		return new Response('Discord attachment backup is scheduled every 10 minutes.');
	},
} satisfies ExportedHandler<Env>;
