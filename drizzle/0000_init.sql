CREATE TABLE "accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject_id" uuid NOT NULL,
	"privy_user_id" text NOT NULL,
	"wallet_id" text NOT NULL,
	"wallet_address" text NOT NULL,
	"rejoined" boolean DEFAULT false NOT NULL,
	"signer_state" text NOT NULL,
	"signer_checked_at" timestamp with time zone,
	"referral_code" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accounts_subject_id_unique" UNIQUE("subject_id"),
	CONSTRAINT "accounts_privy_user_id_unique" UNIQUE("privy_user_id"),
	CONSTRAINT "accounts_wallet_id_unique" UNIQUE("wallet_id"),
	CONSTRAINT "accounts_wallet_address_unique" UNIQUE("wallet_address"),
	CONSTRAINT "accounts_referral_code_unique" UNIQUE("referral_code"),
	CONSTRAINT "accounts_signer_state_ck" CHECK ("accounts"."signer_state" IN ('active', 'missing', 'policy_mismatch'))
);
--> statement-breakpoint
CREATE TABLE "participations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject_id" uuid NOT NULL,
	"account_id" uuid,
	"quest_id" text NOT NULL,
	"status" text NOT NULL,
	"attempt" smallint DEFAULT 1 NOT NULL,
	"privy_transaction_id" text,
	"user_op_hash" text,
	"tx_hash" text,
	"wallet_address" text,
	"gas_cost_wei" numeric(78, 0),
	"reward_points" integer NOT NULL,
	"failure_code" text,
	"requested_via" text NOT NULL,
	"client_id" text,
	"submit_started_at" timestamp with time zone,
	"last_checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"submitted_at" timestamp with time zone,
	"confirmed_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	CONSTRAINT "participations_privy_transaction_id_unique" UNIQUE("privy_transaction_id"),
	CONSTRAINT "participations_subject_quest_uk" UNIQUE("subject_id","quest_id"),
	CONSTRAINT "participations_status_ck" CHECK ("participations"."status" IN ('requested', 'submitted', 'confirmed', 'failed')),
	CONSTRAINT "participations_attempt_ck" CHECK ("participations"."attempt" BETWEEN 1 AND 3),
	CONSTRAINT "participations_failure_ck" CHECK ("participations"."failure_code" IS NULL OR "participations"."failure_code" IN ('policy_denied', 'simulation_failed', 'reverted', 'provider_error', 'expired', 'attempts_exhausted')),
	CONSTRAINT "participations_via_ck" CHECK ("participations"."requested_via" IN ('agent', 'web')),
	CONSTRAINT "participations_reward_ck" CHECK ("participations"."reward_points" >= 0)
);
--> statement-breakpoint
CREATE TABLE "points_ledger" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "points_ledger_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"subject_id" uuid NOT NULL,
	"delta" integer NOT NULL,
	"reason" text NOT NULL,
	"source_type" text NOT NULL,
	"source_id" text NOT NULL,
	"note" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_source_uk" UNIQUE("source_type","source_id"),
	CONSTRAINT "ledger_delta_ck" CHECK ("points_ledger"."delta" <> 0),
	CONSTRAINT "ledger_reason_ck" CHECK ("points_ledger"."reason" IN ('quest_reward', 'referral_reward', 'adjustment')),
	CONSTRAINT "ledger_source_type_ck" CHECK ("points_ledger"."source_type" IN ('participation', 'referral', 'operator')),
	CONSTRAINT "ledger_created_by_ck" CHECK ("points_ledger"."created_by" IN ('system', 'operator')),
	CONSTRAINT "ledger_adjustment_note_ck" CHECK ("points_ledger"."reason" <> 'adjustment' OR "points_ledger"."note" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "quests" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"pause_reason" text,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone,
	"reward_points" integer NOT NULL,
	"reward_cap_points" integer NOT NULL,
	"reward_reserved_points" integer DEFAULT 0 NOT NULL,
	"reward_paid_points" integer DEFAULT 0 NOT NULL,
	"template_id" text,
	"gas_budget_wei" numeric(78, 0) DEFAULT '0' NOT NULL,
	"gas_spent_wei" numeric(78, 0) DEFAULT '0' NOT NULL,
	"content" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quests_kind_ck" CHECK ("quests"."kind" IN ('signup', 'onchain', 'referral')),
	CONSTRAINT "quests_status_ck" CHECK ("quests"."status" IN ('draft', 'active', 'paused', 'ended')),
	CONSTRAINT "quests_period_ck" CHECK ("quests"."ends_at" IS NULL OR "quests"."ends_at" > "quests"."starts_at"),
	CONSTRAINT "quests_reward_ck" CHECK ("quests"."reward_points" >= 0 AND "quests"."reward_cap_points" >= 0),
	CONSTRAINT "quests_reward_cap_ck" CHECK ("quests"."reward_reserved_points" >= 0 AND "quests"."reward_paid_points" >= 0 AND "quests"."reward_reserved_points" + "quests"."reward_paid_points" <= "quests"."reward_cap_points"),
	CONSTRAINT "quests_template_ck" CHECK (("quests"."kind" = 'onchain') = ("quests"."template_id" IS NOT NULL)),
	CONSTRAINT "quests_gas_ck" CHECK ("quests"."gas_budget_wei" >= 0 AND "quests"."gas_spent_wei" >= 0)
);
--> statement-breakpoint
CREATE TABLE "subjects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"handle" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"anonymized_at" timestamp with time zone,
	CONSTRAINT "subjects_handle_unique" UNIQUE("handle")
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_subject_id_subjects_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."subjects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "participations" ADD CONSTRAINT "participations_subject_id_subjects_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."subjects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "participations" ADD CONSTRAINT "participations_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "participations" ADD CONSTRAINT "participations_quest_id_quests_id_fk" FOREIGN KEY ("quest_id") REFERENCES "public"."quests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "points_ledger" ADD CONSTRAINT "points_ledger_subject_id_subjects_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."subjects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "participations_open_idx" ON "participations" USING btree ("status","last_checked_at") WHERE "participations"."status" IN ('requested', 'submitted');--> statement-breakpoint
CREATE INDEX "participations_subject_idx" ON "participations" USING btree ("subject_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ledger_subject_idx" ON "points_ledger" USING btree ("subject_id","created_at" DESC NULLS LAST);