-- Brand kits keep logos as workspace Media references so designs can place them.
ALTER TABLE brand_kits ADD COLUMN logos_json TEXT NOT NULL DEFAULT '[]';
