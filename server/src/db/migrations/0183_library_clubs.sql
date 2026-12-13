CREATE TABLE "club_members" (
	"club_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	CONSTRAINT "club_members_club_id_user_id_pk" PRIMARY KEY("club_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "club_messages" (
	"id" serial PRIMARY KEY NOT NULL,
	"pick_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"checkpoint" integer NOT NULL,
	"body" varchar(2000) NOT NULL,
	"posted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "club_message_checkpoint" CHECK ("club_messages"."checkpoint" in (0,25,50,75,100))
);
--> statement-breakpoint
CREATE TABLE "club_picks" (
	"id" serial PRIMARY KEY NOT NULL,
	"club_id" integer NOT NULL,
	"book_id" integer NOT NULL,
	"phase" varchar(12) DEFAULT 'ballot' NOT NULL,
	"finish_by" timestamp with time zone,
	CONSTRAINT "club_pick_pair" UNIQUE("club_id","id")
);
--> statement-breakpoint
CREATE TABLE "club_votes" (
	"club_id" integer NOT NULL,
	"pick_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	CONSTRAINT "club_votes_club_id_user_id_pk" PRIMARY KEY("club_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "clubs" (
	"id" serial PRIMARY KEY NOT NULL,
	"owner_id" integer NOT NULL,
	"name" varchar(80) NOT NULL,
	"invitation" varchar(64),
	"expires_at" timestamp with time zone,
	CONSTRAINT "clubs_invitation_unique" UNIQUE("invitation")
);
--> statement-breakpoint
ALTER TABLE "club_members" ADD CONSTRAINT "club_members_club_id_clubs_id_fk" FOREIGN KEY ("club_id") REFERENCES "public"."clubs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "club_members" ADD CONSTRAINT "club_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "club_messages" ADD CONSTRAINT "club_messages_pick_id_club_picks_id_fk" FOREIGN KEY ("pick_id") REFERENCES "public"."club_picks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "club_messages" ADD CONSTRAINT "club_messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "club_picks" ADD CONSTRAINT "club_picks_club_id_clubs_id_fk" FOREIGN KEY ("club_id") REFERENCES "public"."clubs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "club_picks" ADD CONSTRAINT "club_picks_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "club_votes" ADD CONSTRAINT "club_votes_club_id_pick_id_club_picks_club_id_id_fk" FOREIGN KEY ("club_id","pick_id") REFERENCES "public"."club_picks"("club_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "club_votes" ADD CONSTRAINT "club_votes_club_id_user_id_club_members_club_id_user_id_fk" FOREIGN KEY ("club_id","user_id") REFERENCES "public"."club_members"("club_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clubs" ADD CONSTRAINT "clubs_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "club_members_user_idx" ON "club_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "club_messages_thread_idx" ON "club_messages" USING btree ("pick_id","checkpoint","id");--> statement-breakpoint
CREATE INDEX "club_messages_user_idx" ON "club_messages" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "club_active_pick" ON "club_picks" USING btree ("club_id") WHERE "club_picks"."phase" = 'reading';--> statement-breakpoint
CREATE UNIQUE INDEX "club_live_book" ON "club_picks" USING btree ("club_id","book_id") WHERE "club_picks"."phase" <> 'past';--> statement-breakpoint
CREATE INDEX "club_pick_book_idx" ON "club_picks" USING btree ("book_id");--> statement-breakpoint
CREATE INDEX "clubs_owner_idx" ON "clubs" USING btree ("owner_id");