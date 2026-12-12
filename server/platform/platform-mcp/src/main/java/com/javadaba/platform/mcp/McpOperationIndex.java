package com.javadaba.platform.mcp;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

/**
 * The two opt-in projections of {@code discover} (card://JAVA-3113), both over the operations the caller can already
 * see, so neither can show what a token's scopes forbid: {@link #grouped} is the lossless index by family, and
 * {@link #search} ranks operations for a free-text intent by key and summary, with common term variants.
 */
final class McpOperationIndex {

    private static final int SEARCH_LIMIT = 15;
    private static final Set<String> STOP = Set.of("a", "an", "the", "on", "to", "of", "for", "by", "in", "with",
            "and", "or", "i", "me", "my", "want", "need", "how", "do", "can", "from", "this", "that", "it", "is");

    /** Words that name one intent: a term the caller types finds an operation that says any of its variants. */
    private static final List<Set<String>> VARIANTS = List.of(
            Set.of("comment", "note", "remark", "reply", "annotation"),
            Set.of("move", "transition", "status", "advance"),
            Set.of("search", "find", "lookup", "query", "list"),
            Set.of("doc", "document", "page", "article"),
            Set.of("create", "add", "new", "open"),
            Set.of("update", "edit", "change", "modify"),
            Set.of("delete", "remove", "drop"),
            Set.of("get", "read", "show", "fetch", "view"),
            Set.of("review", "finding", "sendback", "audit"),
            Set.of("plan", "actionplan", "approach"));

    private McpOperationIndex() {
    }

    /**
     * The lossless, tiny index: {@code {total, families: {family: [suffix...]}, standalone: [key...]}}. Families and
     * suffixes are sorted; a key is {@code family + "." + suffix}, so the prefix is written once and no summary or mode
     * is repeated ({@code discover} with a {@code filter} gives those). A key with no dot is {@code standalone}.
     */
    static Map<String, Object> grouped(List<McpOperationView> visible) {
        Map<String, List<String>> families = new TreeMap<>();
        List<String> standalone = new ArrayList<>();
        for (McpOperationView op : visible) {
            String key = op.key();
            int dot = key.indexOf('.');
            if (dot < 0) {
                standalone.add(key);
            } else {
                families.computeIfAbsent(key.substring(0, dot), f -> new ArrayList<>()).add(key.substring(dot + 1));
            }
        }
        families.values().forEach(Collections::sort);
        Collections.sort(standalone);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("total", visible.size());
        out.put("families", families);
        out.put("standalone", standalone);
        return out;
    }

    /** The best matches for {@code intent}, most relevant first; nothing when no word of it matches anything. */
    static List<Map<String, String>> search(List<McpOperationView> visible, String intent) {
        String exact = intent.trim();
        List<String> wanted = tokens(intent);
        record Hit(McpOperationView op, int score) {
        }
        List<Hit> hits = new ArrayList<>();
        for (McpOperationView op : visible) {
            int score = op.key().equalsIgnoreCase(exact) ? 100 : 0;
            Set<String> keyWords = new LinkedHashSet<>(tokens(op.key()));
            Set<String> summaryWords = new LinkedHashSet<>(tokens(op.summary()));
            for (String word : wanted) {
                score += weigh(word, keyWords, 4, 3) + weigh(word, summaryWords, 2, 1);
            }
            if (score > 0) {
                hits.add(new Hit(op, score));
            }
        }
        return hits.stream().sorted(Comparator.comparingInt(Hit::score).reversed()).limit(SEARCH_LIMIT)
                .map(h -> Map.of("key", h.op().key(), "summary", h.op().summary(), "mode", h.op().mode(), "family",
                        family(h.op().key())))
                .toList();
    }

    private static int weigh(String word, Set<String> words, int direct, int variant) {
        if (words.contains(word)) {
            return direct;
        }
        return VARIANTS.stream().anyMatch(group -> group.contains(word) && group.stream().anyMatch(words::contains))
                ? variant
                : 0;
    }

    static String family(String key) {
        int dot = key.indexOf('.');
        return dot < 0 ? key : key.substring(0, dot);
    }

    private static List<String> tokens(String text) {
        String spaced = text.replaceAll("([a-z0-9])([A-Z])", "$1 $2").toLowerCase(Locale.ROOT);
        List<String> out = new ArrayList<>();
        for (String raw : spaced.split("[^a-z0-9]+")) {
            if (!raw.isEmpty() && !STOP.contains(raw)) {
                out.add(stem(raw));
            }
        }
        return out;
    }

    private static String stem(String word) {
        if (word.length() > 3 && word.endsWith("s") && !word.endsWith("ss")) {
            return word.substring(0, word.length() - 1);
        }
        return word;
    }
}
