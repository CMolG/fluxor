package com.javadaba.contexts.fluxor.domain.ports;

import com.javadaba.contexts.fluxor.domain.HarnessItemKind;

import java.time.Instant;
import java.util.List;
import java.util.Map;

public interface MarketplaceRepository {

    record Listing(String key, HarnessItemKind kind, String title, String description, int version,
            String marketVersion, Instant publishedAt, long forks, Map<String, Object> spec,
            Map<String, Object> flow) {
    }

    record Pair(String item, String companion, long sharedProjects) {
    }

    List<Listing> listings();

    List<Pair> companions(int minimumProjects);
}
