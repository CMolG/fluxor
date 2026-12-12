package com.javadaba.contexts.fluxor.domain.ports;

import java.util.Map;
import java.util.Optional;

/** Writes a flow document from one sentence (JAVA-2403). The answer is never trusted: the service validates it. */
public interface FlowDrafter {

    /** False when no model is configured, or the monthly or daily spend cap stops the call. */
    boolean isAvailable();

    /**
     * @param invalidReason why the previous draft was refused, or null on the first try
     * @return the document as a tree, or empty when the model failed or answered something that is not JSON
     */
    Optional<Map<String, Object>> draft(String sentence, String invalidReason);
}
