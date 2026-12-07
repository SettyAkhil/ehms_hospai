-- UC-1.2: Clinician-configured same-class duplicate therapy alerts.
-- Every drug_class defaults to alert_on_duplicate = FALSE so legitimate dual therapy
-- (e.g. aspirin + clopidogrel in ANTIPLATELET, or dual nitrates) never raises false alarms
-- until a clinician explicitly marks that class as unsafe to duplicate.

ALTER TABLE smartrx.drug_class
    ADD COLUMN IF NOT EXISTS alert_on_duplicate BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS duplicate_severity VARCHAR(10) NOT NULL DEFAULT 'warning'
        CHECK (duplicate_severity IN ('critical','warning','info')),
    ADD COLUMN IF NOT EXISTS duplicate_note TEXT;
