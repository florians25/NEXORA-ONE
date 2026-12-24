-- Bauleistungen (§ 13b Abs. 2 Nr. 4 UStG): am Artikel gekennzeichnet, an der Rechnung zur Prüfung vorgelegt
ALTER TABLE product ADD COLUMN construction boolean NOT NULL DEFAULT false, ADD CONSTRAINT product_construction_service CHECK (NOT construction OR kind = 'service');
ALTER TABLE invoice_item DROP CONSTRAINT invoice_item_supply_check, ADD CONSTRAINT invoice_item_supply_check CHECK (supply IN ('service', 'electronic', 'onsite', 'construction', 'goods', 'goods_13b'));
