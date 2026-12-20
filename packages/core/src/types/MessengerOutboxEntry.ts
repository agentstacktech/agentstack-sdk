/**
 * Durable messenger outbox row (instant-contour F1).
 * Genetic: frontend.social.messenger.outbox.gen1 · SDK I5 (Ecosystem Ultra).
 *
 * Runtime store: `@agentstack/messenger/lib/messengerOutboxStore`.
 */
export interface MessengerOutboxEntry {
  client_message_id: string;
  contour: 'dm' | 'pc_pure' | 'legacy';
  home_project_id: number;
  channel_id: string;
  author_user_id: number;
  body: string;
  extras?: Record<string, unknown>;
  staged_at_ms: number;
  attempts: number;
}