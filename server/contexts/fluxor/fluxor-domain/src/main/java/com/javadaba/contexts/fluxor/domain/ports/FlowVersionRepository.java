package com.javadaba.contexts.fluxor.domain.ports;

import com.javadaba.contexts.fluxor.domain.FlowVersion;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** Released flow versions (JAVA-2403). There is no update: a version is frozen when it is inserted. */
public interface FlowVersionRepository {

    /** Freezes the content as the flow's next number (1 for the first) and answers the stored version. */
    FlowVersion release(UUID flowId, String name, Map<String, Object> definition, Map<String, Object> canvas,
            Instant releasedAt);

    /** The flow's versions, newest first. */
    List<FlowVersion> list(UUID flowId);
}
