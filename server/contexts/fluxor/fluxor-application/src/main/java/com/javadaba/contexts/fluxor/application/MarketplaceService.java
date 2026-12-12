package com.javadaba.contexts.fluxor.application;

import com.javadaba.contexts.fluxor.domain.FluxorException;
import com.javadaba.contexts.fluxor.domain.HarnessItem;
import com.javadaba.contexts.fluxor.domain.HarnessItemKind;
import com.javadaba.contexts.fluxor.domain.ports.MarketplaceRepository;
import jakarta.enterprise.context.ApplicationScoped;

import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

@ApplicationScoped
public class MarketplaceService {
    private static final int MINIMUM_PROJECTS = 5;

    private final MarketplaceRepository market;
    private final HarnessOwnItemService ownItems;

    public MarketplaceService(MarketplaceRepository market, HarnessOwnItemService ownItems) {
        this.market = market;
        this.ownItems = ownItems;
    }

    public record Item(String key, String kind, String title, String description, String author,
            String category, String version, Instant publishedAt, long forks, Map<String, Object> flow,
            List<Summary> inFlows, List<Summary> oftenTakenWith) {
    }

    public record Summary(String key, String kind, String title, String description) {
    }

    public List<Item> list(String kind, String query) {
        String needle = query == null ? "" : query.strip().toLowerCase(Locale.ROOT);
        List<MarketplaceRepository.Listing> listings = market.listings();
        Map<String, Summary> summaries = new HashMap<>();
        Map<String, List<Summary>> inFlows = new HashMap<>();
        for (var entry : listings) {
            String type = marketKind(entry.kind(), entry.spec());
            if (type == null) {
                continue;
            }
            var summary = new Summary(entry.key(), type, title(entry, type), entry.description());
            summaries.put(entry.key(), summary);
            if (entry.flow() != null && entry.flow().get("steps") instanceof List<?> steps) {
                steps.stream().filter(Map.class::isInstance).map(step -> (Map<?, ?>) step)
                        .flatMap(step -> references(step).stream()).distinct()
                        .forEach(key -> inFlows.computeIfAbsent(key, ignored -> new ArrayList<>()).add(summary));
            }
        }
        Map<String, List<Summary>> companions = new HashMap<>();
        for (var pair : market.companions(MINIMUM_PROJECTS)) {
            Summary companion = summaries.get(pair.companion());
            if (pair.sharedProjects() >= MINIMUM_PROJECTS && companion != null) {
                companions.computeIfAbsent(pair.item(), ignored -> new ArrayList<>()).add(companion);
            }
        }
        return listings.stream().filter(entry -> summaries.containsKey(entry.key())).filter(entry -> {
            Summary summary = summaries.get(entry.key());
            return (kind == null || kind.isBlank() || "all".equals(kind) || kind.equals(summary.kind()))
                    && (entry.key() + " " + entry.title() + " " + entry.description())
                            .toLowerCase(Locale.ROOT).contains(needle);
        }).map(entry -> {
            Summary summary = summaries.get(entry.key());
            return new Item(entry.key(), summary.kind(), summary.title(), entry.description(), "Javadaba",
                    category(summary.kind(), entry.spec()),
                    entry.marketVersion() == null ? Integer.toString(entry.version()) : entry.marketVersion(),
                    entry.publishedAt(), entry.forks(), entry.flow(), inFlows.getOrDefault(entry.key(), List.of()),
                    companions.getOrDefault(entry.key(), List.of()));
        }).toList();
    }

    public HarnessOwnItemService.Forked fork(UUID accountId, String kind, String key) {
        HarnessItem source = ownItems.item(accountId, key, null);
        if (!kind.equals(marketKind(source.kind(), source.spec())) || source.own() && source.ownership().retired()) {
            throw new FluxorException("market_item_not_found", "No " + kind + " named " + key + " is available.", 404);
        }
        return ownItems.fork(accountId, source);
    }

    private static List<String> references(Map<?, ?> step) {
        List<String> keys = new ArrayList<>();
        for (String field : List.of("roleId", "stepId")) {
            if (step.get(field) instanceof String key) {
                keys.add(key);
            }
        }
        if (step.get("modIds") instanceof List<?> mods) {
            mods.stream().filter(String.class::isInstance).map(String.class::cast).forEach(keys::add);
        }
        return keys.stream().map(key -> key.split("@", 2)[0]).toList();
    }

    private static String marketKind(HarnessItemKind kind, Map<String, Object> spec) {
        if (kind == HarnessItemKind.PRESET) {
            return "preset";
        }
        return switch (String.valueOf(spec.get("atom"))) {
            case "role", "mod", "flow" -> spec.get("atom").toString();
            case "null" -> kind == HarnessItemKind.SKILL
                    ? "skill"
                    : "role".equals(spec.get("exclusiveGroup")) ? "role" : null;
            default -> null;
        };
    }

    private static String title(MarketplaceRepository.Listing entry, String kind) {
        return switch (kind) {
            case "role" -> entry.key();
            case "flow" -> entry.key().substring(0, 1).toUpperCase(Locale.ROOT)
                    + entry.key().substring(1).replace('-', ' ');
            default -> entry.title();
        };
    }

    private static String category(String kind, Map<String, Object> spec) {
        if ("role".equals(kind) && spec.get("tags") instanceof List<?> tags
                && (tags.contains("code-review") || tags.contains("testing") || tags.contains("quality"))) {
            return "Quality and tests";
        }
        if (spec.get("domains") instanceof List<?> domains && !domains.isEmpty()
                && domains.getFirst() instanceof String domain && !domain.isBlank() && !"universal".equals(domain)) {
            return domain.substring(0, 1).toUpperCase(Locale.ROOT) + domain.substring(1).replace('-', ' ');
        }
        return null;
    }
}
