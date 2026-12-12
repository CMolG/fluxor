package com.javadaba.contexts.fluxor.domain;

import java.time.Instant;
import java.util.Map;
import java.util.UUID;

/**
 * One released version of a flow (JAVA-2403): the {@code fluxor-flow} document and, when the flow was
 * drawn, its canvas, frozen under a number at the moment of the release. Nothing updates a version once
 * it exists, so editing the flow afterwards never changes it.
 */
public record FlowVersion(
        UUID flowId,
        int number,
        String name,
        Map<String, Object> definition,
        Map<String, Object> canvas,
        Instant releasedAt) {
}
