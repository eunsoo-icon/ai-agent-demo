CREATE TABLE "settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settings_key_ck" CHECK ("settings"."key" IN ('execution_kill_switch', 'global_gas_budget_wei'))
);
--> statement-breakpoint
CREATE TABLE "webhook_events" (
	"event_id" text PRIMARY KEY NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "audit_events" DROP CONSTRAINT "audit_event_type_ck";--> statement-breakpoint
CREATE INDEX "webhook_events_received_idx" ON "webhook_events" USING btree ("received_at");--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_event_type_ck" CHECK ("audit_events"."event_type" IN ('account.created', 'wallet.signer_added', 'wallet.signer_policy_mismatch', 'wallet.signer_removed', 'agent.connected', 'agent.token_revoked', 'agent.disconnected', 'quest.participation_requested', 'quest.participation_submitted', 'quest.participation_confirmed', 'quest.participation_failed', 'points.credited', 'points.adjusted', 'referral.attributed', 'referral.rewarded', 'referral.voided', 'quest.updated', 'quest.paused', 'account.withdrawn', 'security.kill_switch_on'));