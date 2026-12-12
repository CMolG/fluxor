package com.javadaba.platform.mcp;

import com.fasterxml.jackson.databind.JsonNode;

import java.util.function.Supplier;

/**
 * The value of a parameter a call left out, read from the call's other parameters (card://JAVA-2602: a card key names
 * its project). Asked only when the operation declares the name and the call lacks it, before the call is validated.
 * It answers {@code null} when it has no certain value, and throws a {@link McpToolException} when the call's own
 * parameters point at several values or contradict each other, so an agent is told to name it instead of being given
 * a guess.
 */
@FunctionalInterface
public interface McpParamDefault {

    JsonNode valueFor(JsonNode params);

    /** A default that does not depend on the call (card://JAVA-2189's single active project). */
    static McpParamDefault of(Supplier<JsonNode> supplier) {
        return params -> supplier.get();
    }
}
