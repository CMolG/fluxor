package com.javadaba.platform.mcp;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

/** The opt-in {@code discover} projections (card://JAVA-3113): a grouped index and an intent search. */
class McpDiscoverProjectionsTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final Map<String, Object> NO_INPUT = McpSchemas.schema(Map.of(), List.of());

    private static McpOperation<String> op(String key, String summary, String mode) {
        return new McpOperation<>(key, summary, mode, "demo:" + mode, NO_INPUT, Map.of(), (c, p) -> Map.of());
    }

    private final List<McpOperation<String>> all = List.of(
            op("cards.get", "One card's full detail by key.", McpOperation.READ),
            op("cards.comment", "Adds a remark to a card.", McpOperation.WRITE),
            op("cards.move", "Moves a card to another status.", McpOperation.WRITE),
            op("docs.search", "Full-text search over documents.", McpOperation.READ),
            op("whoami", "The calling account.", McpOperation.READ));
    private final McpJsonRpcServer server = new McpJsonRpcServer("demo", "Demo", MAPPER);

    private JsonNode discover(List<McpOperation<String>> visible, Map<String, Object> arguments) {
        McpJsonRpcServer.Backend backend = new McpJsonRpcServer.Backend() {
            @Override
            public List<McpOperationView> discover(String filter) {
                return visible.stream().map(McpOperation::view).toList();
            }

            @Override
            public Object query(String operation, JsonNode params) {
                return Map.of();
            }
        };
        JsonNode reply = server.handle(MAPPER.valueToTree(Map.of("jsonrpc", "2.0", "id", 1, "method", "tools/call",
                "params", Map.of("name", "discover", "arguments", arguments))), backend).body();
        return reply.at("/result/structuredContent");
    }

    @Test
    void withoutOptInDiscoverStaysTheFlatIndex() {
        JsonNode payload = discover(all, Map.of());

        assertThat(payload.get("operations")).hasSize(5);
        assertThat(payload.has("families")).isFalse();
        assertThat(payload.get("operations").get(0).fieldNames()).toIterable()
                .containsExactlyInAnyOrder("key", "summary", "mode");
    }

    @Test
    void theIndexViewIsSortedSuffixesOnlyAndLosesNoVisibleOperation() {
        JsonNode payload = discover(all, Map.of("view", "index"));

        assertThat(payload.get("total").asInt()).isEqualTo(5);
        assertThat(payload.get("families").toString())
                .isEqualTo("{\"cards\":[\"comment\",\"get\",\"move\"],\"docs\":[\"search\"]}");
        assertThat(payload.get("standalone").toString()).isEqualTo("[\"whoami\"]");
        List<String> keys = new ArrayList<>();
        payload.get("families").fields().forEachRemaining(f -> f.getValue()
                .forEach(suffix -> keys.add(f.getKey() + "." + suffix.asText())));
        payload.get("standalone").forEach(k -> keys.add(k.asText()));
        assertThat(keys).containsExactlyInAnyOrder("cards.get", "cards.comment", "cards.move", "docs.search",
                "whoami");
        assertThat(payload.toString()).doesNotContain("summary").doesNotContain("remark");
    }

    @Test
    void theIndexViewListsOnlyWhatTheCallerCanSee() {
        JsonNode payload = discover(all.stream().filter(o -> o.mode().equals("read")).toList(),
                Map.of("view", "index"));

        assertThat(payload.toString()).doesNotContain("cards.comment").doesNotContain("cards.move");
        assertThat(payload.get("total").asInt()).isEqualTo(3);
    }

    @Test
    void anIntentFindsOperationsByKeyAndBySummaryIncludingVariants() {
        assertThat(firstKey(discover(all, Map.of("intent", "comment on a card")))).isEqualTo("cards.comment");
        // "note" is in neither the key nor the summary: a term variant of "remark".
        assertThat(firstKey(discover(all, Map.of("intent", "add a note")))).isEqualTo("cards.comment");
        assertThat(firstKey(discover(all, Map.of("intent", "transition status")))).isEqualTo("cards.move");
        assertThat(firstKey(discover(all, Map.of("intent", "find documents")))).isEqualTo("docs.search");
        assertThat(firstKey(discover(all, Map.of("intent", "cards.get")))).isEqualTo("cards.get");
    }

    @Test
    void anIntentNeverSurfacesWhatTheCallerCannotSeeAndAnUnknownOneIsEmpty() {
        List<McpOperation<String>> reads = all.stream().filter(o -> o.mode().equals("read")).toList();

        assertThat(discover(reads, Map.of("intent", "add a note")).get("operations").toString())
                .doesNotContain("cards.comment");
        assertThat(discover(all, Map.of("intent", "zzzqqq")).get("operations")).isEmpty();
    }

    private static String firstKey(JsonNode payload) {
        return payload.get("operations").get(0).get("key").asText();
    }
}
