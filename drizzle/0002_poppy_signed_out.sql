CREATE TABLE "poppy_clients" (
	"client_id" text PRIMARY KEY NOT NULL,
	"display_name" text,
	"logo_uri" text,
	"blocked" boolean DEFAULT false NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "poppy_replay" (
	"kind" text NOT NULL,
	"client_id" text NOT NULL,
	"jti" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "poppy_replay_kind_client_id_jti_pk" PRIMARY KEY("kind","client_id","jti"),
	CONSTRAINT "replay_kind_ck" CHECK ("poppy_replay"."kind" IN ('session', 'assertion'))
);
--> statement-breakpoint
CREATE TABLE "poppy_sessions" (
	"client_id" text NOT NULL,
	"sid" text NOT NULL,
	"poppy_user_id" text NOT NULL,
	"agent_id" text,
	"account_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "poppy_sessions_client_id_sid_pk" PRIMARY KEY("client_id","sid")
);
--> statement-breakpoint
CREATE TABLE "rate_limit_counters" (
	"key" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "rate_limit_counters_key_window_start_pk" PRIMARY KEY("key","window_start")
);
--> statement-breakpoint
ALTER TABLE "poppy_sessions" ADD CONSTRAINT "poppy_sessions_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "replay_expires_idx" ON "poppy_replay" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "sessions_account_idx" ON "poppy_sessions" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "rl_window_idx" ON "rate_limit_counters" USING btree ("window_start");