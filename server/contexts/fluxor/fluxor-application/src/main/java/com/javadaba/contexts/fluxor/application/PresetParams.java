package com.javadaba.contexts.fluxor.application;

import com.javadaba.contexts.fluxor.domain.FluxorException;

import java.util.Map;
import java.util.UUID;

/** The params a person may give when applying a preset: only the Officium project id, and a real UUID. */
final class PresetParams {

    private PresetParams() {
    }

    static Map<String, String> checked(Map<String, String> extra) {
        extra.forEach((name, value) -> {
            if (!HarnessSnapshotService.OFFICIUM_PROJECT_ID.equals(name)) {
                throw new FluxorException("harness_preset_param_unknown", name + " is not a param a preset takes", 422);
            }
            try {
                UUID.fromString(value);
            } catch (IllegalArgumentException e) {
                throw new FluxorException("invalid_officium_project_id", "The Officium project id is a UUID", 422);
            }
        });
        return extra;
    }
}
