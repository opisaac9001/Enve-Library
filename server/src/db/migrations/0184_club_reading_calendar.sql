CREATE TABLE "club_attendees" (
	"meeting_id" integer NOT NULL,
	"club_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	CONSTRAINT "club_attendees_meeting_id_user_id_pk" PRIMARY KEY("meeting_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "club_checkpoints" (
	"pick_id" integer NOT NULL,
	"club_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"checkpoint" integer NOT NULL,
	CONSTRAINT "club_checkpoints_pick_id_user_id_pk" PRIMARY KEY("pick_id","user_id"),
	CONSTRAINT "club_private_checkpoint" CHECK ("club_checkpoints"."checkpoint" in (25,50,75,100))
);
--> statement-breakpoint
CREATE TABLE "club_meetings" (
	"id" serial PRIMARY KEY NOT NULL,
	"club_id" integer NOT NULL,
	"pick_id" integer NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"checkpoint" integer NOT NULL,
	CONSTRAINT "club_meetings_pick_id_unique" UNIQUE("pick_id"),
	CONSTRAINT "club_meeting_pair" UNIQUE("club_id","id"),
	CONSTRAINT "club_meeting_checkpoint" CHECK ("club_meetings"."checkpoint" in (0,25,50,75,100))
);
--> statement-breakpoint
ALTER TABLE "club_picks" ADD COLUMN "closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "club_attendees" ADD CONSTRAINT "club_attendees_club_id_meeting_id_club_meetings_club_id_id_fk" FOREIGN KEY ("club_id","meeting_id") REFERENCES "public"."club_meetings"("club_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "club_attendees" ADD CONSTRAINT "club_attendees_club_id_user_id_club_members_club_id_user_id_fk" FOREIGN KEY ("club_id","user_id") REFERENCES "public"."club_members"("club_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "club_checkpoints" ADD CONSTRAINT "club_checkpoints_club_id_pick_id_club_picks_club_id_id_fk" FOREIGN KEY ("club_id","pick_id") REFERENCES "public"."club_picks"("club_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "club_checkpoints" ADD CONSTRAINT "club_checkpoints_club_id_user_id_club_members_club_id_user_id_fk" FOREIGN KEY ("club_id","user_id") REFERENCES "public"."club_members"("club_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "club_meetings" ADD CONSTRAINT "club_meetings_club_id_pick_id_club_picks_club_id_id_fk" FOREIGN KEY ("club_id","pick_id") REFERENCES "public"."club_picks"("club_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "club_archive_idx" ON "club_picks" USING btree ("club_id","phase","id");