-- Riders' fixes for the Karoo (/fixes): stops by position.
CREATE INDEX IF NOT EXISTS stops_position ON stops (lat, lon);
