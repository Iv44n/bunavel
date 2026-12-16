-- drizzle-kit can't express an exclusion constraint, so this migration is written by hand.
-- btree_gist lets a GiST index compare resource_id with =; the role running the migrations must
-- be allowed to create it.
CREATE EXTENSION IF NOT EXISTS btree_gist;--> statement-breakpoint
-- The last line of defence: two confirmed bookings of one resource can never overlap.
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_no_overlap" EXCLUDE USING gist (
  "resource_id" WITH =,
  tstzrange("starts_at", "ends_at", '[)') WITH &&
) WHERE ("status" = 'confirmed');
