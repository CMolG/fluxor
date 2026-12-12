package com.javadaba.contexts.fluxor.infrastructure.adapters.outbound;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.javadaba.contexts.fluxor.domain.HarnessItemKind;
import com.javadaba.contexts.fluxor.domain.ports.MarketplaceRepository;
import jakarta.enterprise.context.ApplicationScoped;

import javax.sql.DataSource;
import java.io.IOException;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

@ApplicationScoped
public class JdbcMarketplaceRepository implements MarketplaceRepository {

    private static final TypeReference<Map<String, Object>> JSON = new TypeReference<>() {
    };

    private static final String LISTINGS = """
            with latest as (
                select distinct on (key) key, kind, title, description, version, market_version, created_at, spec
                from fluxor_harness_item where owner_account_id is null order by key, version desc
            ), forks as (
                select forked_from ->> 'key' as source, count(*) as count
                from fluxor_harness_item where version = 1 and forked_from is not null
                group by forked_from ->> 'key'
            )
            select latest.*, coalesce(forks.count, 0) as forks
            from latest left join forks on forks.source = latest.key
            order by latest.key
            """;

    // Both sides are published atoms. Suppress pairs below the threshold so no
    // recommendation reveals the contents of a single project's harness.
    private static final String COMPANIONS = """
            with market_keys as (
                select distinct key from fluxor_harness_item where owner_account_id is null
            ), active as (
                select project_id, item_key from fluxor_harness_project_item
                join market_keys on key = item_key where removed_revision is null
            ), pairs as (
                select a.item_key as item, b.item_key as companion, count(*) as shared
                from active a join active b on a.project_id = b.project_id and a.item_key <> b.item_key
                group by a.item_key, b.item_key having count(*) >= ?
            ), ranked as (
                select *, row_number() over (partition by item order by shared desc, companion) as rank
                from pairs
            )
            select item, companion, shared from ranked where rank <= 5 order by item, rank
            """;

    private final DataSource dataSource;
    private final ObjectMapper objectMapper;

    public JdbcMarketplaceRepository(DataSource dataSource, ObjectMapper objectMapper) {
        this.dataSource = dataSource;
        this.objectMapper = objectMapper;
    }

    @Override
    public List<Listing> listings() {
        List<Listing> listings = new ArrayList<>();
        try (var connection = dataSource.getConnection();
                var statement = connection.prepareStatement(LISTINGS);
                var rows = statement.executeQuery()) {
            while (rows.next()) {
                String key = rows.getString("key");
                Map<String, Object> spec = objectMapper.readValue(rows.getString("spec"), JSON);
                listings.add(new Listing(key, HarnessItemKind.fromDb(rows.getString("kind")), rows.getString("title"),
                        rows.getString("description"), rows.getInt("version"), rows.getString("market_version"),
                        rows.getTimestamp("created_at").toInstant(), rows.getLong("forks"), spec, flow(key, spec)));
            }
        } catch (SQLException | IOException ex) {
            throw new IllegalStateException("Unable to read the Fluxor Marketplace catalog", ex);
        }
        return listings;
    }

    private Map<String, Object> flow(String key, Map<String, Object> spec) throws IOException {
        // The seed stores the flow's canvas in its inventory card, the same source the harness pulls.
        if (!"flow".equals(spec.get("atom")) || !(spec.get("card") instanceof String card)) {
            return null;
        }
        Map<String, Object> flow = new HashMap<>(objectMapper.readValue(card, JSON));
        flow.put("id", key);
        flow.put("kind", "flow");
        return flow;
    }

    @Override
    public List<Pair> companions(int minimumProjects) {
        List<Pair> pairs = new ArrayList<>();
        try (var connection = dataSource.getConnection();
                var statement = connection.prepareStatement(COMPANIONS)) {
            statement.setInt(1, minimumProjects);
            try (var rows = statement.executeQuery()) {
                while (rows.next()) {
                    pairs.add(new Pair(rows.getString("item"), rows.getString("companion"), rows.getLong("shared")));
                }
            }
        } catch (SQLException ex) {
            throw new IllegalStateException("Unable to read Marketplace recommendations", ex);
        }
        return pairs;
    }
}
