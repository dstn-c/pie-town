-- Which routes appear on the public Races page (/race/). Every published route stays in /catalog
-- for Karoos; only listed ones (recognized events) are shown to dot watchers. Moderators toggle it
-- in /admin/ ("On Races page"). Existing dated routes stay listed except the owner's personal
-- Fort Collins → Steamboat ride.
ALTER TABLE routes ADD COLUMN listed INTEGER NOT NULL DEFAULT 0;
UPDATE routes SET listed = 1 WHERE race_start IS NOT NULL AND id <> 'fc-steamboat';
