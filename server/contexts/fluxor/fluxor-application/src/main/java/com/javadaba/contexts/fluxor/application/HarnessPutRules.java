package com.javadaba.contexts.fluxor.application;

import com.javadaba.contexts.fluxor.domain.FluxorException;
import com.javadaba.contexts.fluxor.domain.HarnessItem;

/** What a put of one item must satisfy, and whether it leaves the item following the catalog. */
final class HarnessPutRules {

    private HarnessPutRules() {
    }

    /** A retired own item is kept by the projects carrying it; no new project adds it. */
    static void requireAddable(HarnessItem item, boolean carried) {
        if (item.own() && item.ownership().retired() && !carried) {
            throw new FluxorException("harness_item_retired",
                    item.key() + " is retired: the projects carrying it keep it, no new one adds it", 422);
        }
    }

    /**
     * An own item put with no version follows its author's next versions (JAVA-750); a market item follows
     * the catalog only when the put asks for it, and never beside a version, which always pins (JAVA-2325).
     */
    static boolean follows(HarnessItem item, HarnessService.ItemChange change) {
        if (Boolean.TRUE.equals(change.follow()) && change.version() != null) {
            throw new FluxorException("follow_with_version",
                    "A version pins " + change.key() + ": 'follow' and 'version' are exclusive", 422);
        }
        return item.own() ? change.version() == null : Boolean.TRUE.equals(change.follow());
    }
}
