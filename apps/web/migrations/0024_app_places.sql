-- Where each person shows apps. An app is in the sidebar only once someone
-- puts it there. Beside messages ('side'), in the message list ('inbox') and
-- while writing ('compose') it shows until they hide it. So a row there with
-- shown 0 hides an app, and no row means the default.
CREATE TABLE app_places (
  email TEXT NOT NULL,
  app_id TEXT NOT NULL,
  place TEXT NOT NULL CHECK(place IN ('sidebar','side','inbox','compose')),
  shown INTEGER NOT NULL DEFAULT 1,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (email, app_id, place)
);
CREATE INDEX app_places_app ON app_places(app_id);

-- The number an app shows beside its name in the sidebar, and its tone.
ALTER TABLE apps ADD COLUMN badge INTEGER NOT NULL DEFAULT 0;
ALTER TABLE apps ADD COLUMN badge_tone TEXT;
