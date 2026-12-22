-- Audit actions for the doctor's verdict on a fact read from the consultation.
ALTER TABLE smartrx.intervention_audit_log DROP CONSTRAINT IF EXISTS intervention_audit_log_action_taken_check;
ALTER TABLE smartrx.intervention_audit_log ADD CONSTRAINT intervention_audit_log_action_taken_check
    CHECK (action_taken IN ('SWAPPED','DOSE_ADJUSTED','REMOVED','OVERRIDDEN','ENGINE_UNAVAILABLE_OVERRIDE',
                            'ALLERGY_FROM_CONSULT','REACTION_DISMISSED','CONTEXT_CONFIRMED','CONTEXT_CORRECTED','CONTEXT_UNCERTAIN',
                            'FACT_VERIFIED','FACT_REJECTED','FACT_EDITED'));
