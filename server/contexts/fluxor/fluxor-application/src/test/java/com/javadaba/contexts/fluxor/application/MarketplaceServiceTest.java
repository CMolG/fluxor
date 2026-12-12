package com.javadaba.contexts.fluxor.application;

import com.javadaba.contexts.fluxor.domain.HarnessItemKind;
import com.javadaba.contexts.fluxor.domain.ports.MarketplaceRepository;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

class MarketplaceServiceTest {

    private static final Instant PUBLISHED = Instant.parse("2026-11-14T16:00:00Z");
    private static final MarketplaceRepository.Listing ROLE = listing("code-reviewer", "code-reviewer",
            "Review changes before merging", HarnessItemKind.DIRECTIVE, Map.of("atom", "role",
                    "tags", List.of("code-review")),
            null, 2);
    private static final MarketplaceRepository.Listing MOD = listing("regression-sentinel", "Regression sentinel",
            "Look for repeat failures", HarnessItemKind.DIRECTIVE, Map.of("atom", "mod"), null, 0);
    private static final MarketplaceRepository.Listing SKILL = listing("verify-layout", "Verify layout",
            "Verify responsive layout", HarnessItemKind.SKILL, Map.of(), null, 0);
    private static final MarketplaceRepository.Listing FLOW = listing("review-changes", "Review changes",
            "Review a proposed change", HarnessItemKind.DIRECTIVE, Map.of("atom", "flow"),
            Map.of("steps", List.of(Map.of("roleId", "code-reviewer", "modIds", List.of("regression-sentinel")),
                    Map.of("roleId", "code-reviewer"))),
            0);
    private static final MarketplaceRepository.Listing PRESET = listing("project-preset", "Project preset",
            "A harness for a project", HarnessItemKind.PRESET, Map.of(), null, 0);

    private final MarketplaceService market = new MarketplaceService(new Fixture(), null);

    @Test
    void filtersPublishedItemsByKindAndSearch() {
        assertThat(market.list(null, null)).extracting(MarketplaceService.Item::kind)
                .containsExactly("role", "mod", "skill", "flow", "preset");
        assertThat(market.list("role", "  BEFORE merging ")).singleElement().satisfies(item -> {
            assertThat(item.key()).isEqualTo("code-reviewer");
            assertThat(item.category()).isEqualTo("Quality and tests");
            assertThat(item.author()).isEqualTo("Javadaba");
            assertThat(item.forks()).isEqualTo(2);
            assertThat(item.publishedAt()).isEqualTo(PUBLISHED);
            assertThat(item.version()).isEqualTo("1.2.0");
        });
        assertThat(market.list("skill", "review")).isEmpty();
    }

    @Test
    void showsFlowMembershipOnceAndSuppressesRecommendationsBelowFiveProjects() {
        assertThat(market.list("role", null)).singleElement().satisfies(item -> {
            assertThat(item.inFlows()).extracting(MarketplaceService.Summary::key).containsExactly("review-changes");
            assertThat(item.oftenTakenWith()).extracting(MarketplaceService.Summary::key)
                    .containsExactly("regression-sentinel");
        });
        assertThat(market.list("mod", null)).singleElement().satisfies(item -> {
            assertThat(item.forks()).isZero();
            assertThat(item.inFlows()).extracting(MarketplaceService.Summary::key).containsExactly("review-changes");
        });
    }

    private static MarketplaceRepository.Listing listing(String key, String title, String description,
            HarnessItemKind kind, Map<String, Object> spec, Map<String, Object> flow, long forks) {
        return new MarketplaceRepository.Listing(key, kind, title, description, 2, "1.2.0", PUBLISHED, forks, spec,
                flow);
    }

    private static class Fixture implements MarketplaceRepository {

        @Override
        public List<Listing> listings() {
            return List.of(ROLE, MOD, SKILL, FLOW, PRESET);
        }

        @Override
        public List<Pair> companions(int minimumProjects) {
            assertThat(minimumProjects).isEqualTo(5);
            return List.of(new Pair(ROLE.key(), SKILL.key(), 4), new Pair(ROLE.key(), MOD.key(), 5),
                    new Pair(ROLE.key(), "a-private-item", 6));
        }
    }
}
