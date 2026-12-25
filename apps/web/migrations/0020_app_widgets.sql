-- The widgets each person put on their Home, in order. Nothing is there
-- until someone adds it. (Floating ones belong to a screen, not an account,
-- so the browser remembers those.)
CREATE TABLE app_widgets (
  email TEXT NOT NULL,
  app_id TEXT NOT NULL,
  widget TEXT NOT NULL,
  size TEXT NOT NULL CHECK(size IN ('small','wide')),
  position INTEGER NOT NULL,
  PRIMARY KEY (email, app_id, widget)
);
CREATE INDEX app_widgets_app ON app_widgets(app_id);
