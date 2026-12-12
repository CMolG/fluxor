package com.javadaba.platform.mcp;

import com.fasterxml.jackson.databind.JsonNode;

import java.util.List;
import java.util.Map;
import java.util.function.BiFunction;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.Predicate;
import java.util.function.Supplier;

/**
 * The one {@link McpJsonRpcServer.Backend} every authenticated product MCP server is built from.
 * It knows no HTTP and no OAuth: the product hands it what is its own (who may run an operation,
 * who the caller is, how its exceptions read as tool errors) and gets the order every server
 * shares: find the operation, authorize it, resolve the caller, run it, translate a failure.
 */
public final class McpBackends {

    /** The tail of the {@code unknown_operation} message most servers carry. */
    public static final String DISCOVER_HINT = ". discover lists them.";

    private McpBackends() {
    }

    /**
     * @param authorize runs once the operation is found, before anything else of it runs; throws to refuse
     * @param caller resolves who is calling from the call's own params
     * @param translate turns a product exception into the tool error an agent reads (any other
     *        exception passes through unchanged by returning it)
     * @param unknownSuffix appended to {@code No such operation: <op>}
     */
    public static <C> McpJsonRpcServer.Backend of(McpOperationRegistry<C> registry,
            Consumer<McpOperation<C>> authorize, Function<JsonNode, C> caller,
            Function<RuntimeException, RuntimeException> translate, String unknownSuffix) {
        return of(registry, authorize, caller, translate, unknownSuffix, (op, call) -> call.get());
    }

    /** @param around wraps the call itself (a guard around minting operations), inside the translation */
    public static <C> McpJsonRpcServer.Backend of(McpOperationRegistry<C> registry,
            Consumer<McpOperation<C>> authorize, Function<JsonNode, C> caller,
            Function<RuntimeException, RuntimeException> translate, String unknownSuffix,
            BiFunction<McpOperation<C>, Supplier<Object>, Object> around) {
        return of(registry, authorize, caller, translate, unknownSuffix, around, Map.of());
    }

    /** @param defaults a value for a param the call left out, asked only when the operation declares it (JAVA-2189) */
    public static <C> McpJsonRpcServer.Backend of(McpOperationRegistry<C> registry,
            Consumer<McpOperation<C>> authorize, Function<JsonNode, C> caller,
            Function<RuntimeException, RuntimeException> translate, String unknownSuffix,
            BiFunction<McpOperation<C>, Supplier<Object>, Object> around,
            Map<String, McpParamDefault> defaults) {
        return of(registry, authorize, caller, translate, unknownSuffix, around, defaults, op -> true);
    }

    /**
     * @param visible whether the caller can run an operation at all; the rest never reaches {@code discover} or a tool list.
     *        The caller is resolved from the call's params once its defaults are filled (card://JAVA-2602), so a value
     *        a default supplied labels the caller as a value the call sent would.
     */
    public static <C> McpJsonRpcServer.Backend of(McpOperationRegistry<C> registry,
            Consumer<McpOperation<C>> authorize, Function<JsonNode, C> caller,
            Function<RuntimeException, RuntimeException> translate, String unknownSuffix,
            BiFunction<McpOperation<C>, Supplier<Object>, Object> around,
            Map<String, McpParamDefault> defaults, Predicate<McpOperation<C>> visible) {
        return new McpJsonRpcServer.Backend() {
            @Override
            public List<McpOperationView> discover(String filter) {
                return registry.discover(filter).stream().filter(visible).map(McpOperation::view).toList();
            }

            @Override
            public Object query(String operation, JsonNode params) {
                McpOperation<C> op = registry.find(operation)
                        .orElseThrow(() -> new McpToolException("unknown_operation",
                                "No such operation: " + operation + unknownSuffix, "/operation", null));
                authorize.accept(op);
                try {
                    JsonNode filled = registry.prepare(operation, params, defaults);
                    return around.apply(op, () -> registry.query(caller.apply(filled), operation, filled, Map.of()));
                } catch (RuntimeException ex) {
                    throw translate.apply(ex);
                }
            }
        };
    }

    /** No translation: every failure reaches the server as it was thrown. */
    public static final Function<RuntimeException, RuntimeException> UNTRANSLATED = ex -> ex;
}
