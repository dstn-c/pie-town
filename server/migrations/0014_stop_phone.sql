-- Store optional business phone number on stops so riders and moderators can call
-- when opening hours are unknown or need checking.
ALTER TABLE stops ADD COLUMN phone TEXT;
