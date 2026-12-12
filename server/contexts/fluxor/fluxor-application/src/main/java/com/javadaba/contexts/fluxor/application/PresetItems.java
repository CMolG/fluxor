package com.javadaba.contexts.fluxor.application;

import com.javadaba.contexts.fluxor.domain.HarnessItem;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** What a preset adds (JAVA-161), market or saved (card://JAVA-2008): its listed items as changes. */
final class PresetItems {

    private PresetItems() {
    }

    static List<HarnessService.ItemChange> of(HarnessItem preset) {
        return of(preset, Map.of());
    }

    /**
     * The same, where an item whose params name a {@code {{NAME}}} placeholder given in {@code extra}
     * also carries that param (card://JAVA-2146): the id a Local project gives once at apply time.
     */
    @SuppressWarnings("unchecked")
    static List<HarnessService.ItemChange> of(HarnessItem preset, Map<String, String> extra) {
        if (!(preset.spec().get("items") instanceof List<?> listed)) {
            throw new IllegalStateException("Preset " + preset.key() + " has no items list");
        }
        List<HarnessService.ItemChange> changes = new ArrayList<>();
        for (Object entry : listed) {
            if (!(entry instanceof Map<?, ?> map) || !(map.get("key") instanceof String key)) {
                throw new IllegalStateException("Preset " + preset.key() + " lists an item with no key: " + entry);
            }
            Integer version = map.get("version") instanceof Number n ? n.intValue() : null;
            Map<String, Object> params = map.get("params") instanceof Map<?, ?> p ? (Map<String, Object>) p : null;
            changes.add(new HarnessService.ItemChange(key, version, withExtra(params, extra)));
        }
        return changes;
    }

    private static Map<String, Object> withExtra(Map<String, Object> params, Map<String, String> extra) {
        if (params == null || extra.isEmpty()) {
            return params;
        }
        Map<String, Object> all = new LinkedHashMap<>(params);
        extra.forEach((name, value) -> {
            if (params.toString().contains("{{" + name + "}}")) {
                all.put(name, value);
            }
        });
        return all;
    }
}
