package com.javadaba.contexts.fluxor.domain.ports;

import java.util.Map;

/** Anonymous role counts by event source (card://JAVA-2282). */
public interface RoleDownloadRepository {

    enum Source {
        CATALOG_CLICK, MARKDOWN_RESPONSE
    }

    /** Adds one event. False when the role is new and this source already has {@code maxRoles} counters. */
    boolean increment(Source source, String roleId, int maxRoles);

    /** Counts of roles that have at least one event from this source. */
    Map<String, Long> counts(Source source);
}
