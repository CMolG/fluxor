package com.javadaba.contexts.fluxor.application;

import com.javadaba.contexts.fluxor.domain.ports.RoleDownloadRepository;
import com.javadaba.contexts.fluxor.domain.ports.RoleDownloadRepository.Source;
import org.junit.jupiter.api.Test;

import java.util.EnumMap;
import java.util.Map;
import java.util.TreeMap;

import static org.assertj.core.api.Assertions.assertThat;

class RoleDownloadsTest {

    private static final class Fake implements RoleDownloadRepository {
        final Map<Source, Map<String, Long>> bySource = new EnumMap<>(Source.class);

        @Override
        public boolean increment(Source source, String roleId, int maxRoles) {
            var rows = counts(source);
            if (!rows.containsKey(roleId) && rows.size() >= maxRoles) {
                return false;
            }
            rows.merge(roleId, 1L, Long::sum);
            return true;
        }

        @Override
        public Map<String, Long> counts(Source source) {
            return bySource.computeIfAbsent(source, ignored -> new TreeMap<>());
        }
    }

    @Test
    void aReportedDownloadAddsOneAndNothingElseIsKept() {
        RoleDownloads downloads = new RoleDownloads(new Fake());
        assertThat(downloads.record(Source.MARKDOWN_RESPONSE, "code-reviewer")).isTrue();
        assertThat(downloads.record(Source.MARKDOWN_RESPONSE, "code-reviewer")).isTrue();
        assertThat(downloads.record(Source.CATALOG_CLICK, "code-reviewer")).isTrue();
        assertThat(downloads.counts(Source.CATALOG_CLICK)).containsExactly(Map.entry("code-reviewer", 1L));
        assertThat(downloads.counts(Source.MARKDOWN_RESPONSE)).containsExactly(Map.entry("code-reviewer", 2L));
    }

    @Test
    void anIdThatIsNotARoleIdIsRefusedAndStoresNothing() {
        Fake fake = new Fake();
        RoleDownloads downloads = new RoleDownloads(fake);
        assertThat(downloads.record(Source.MARKDOWN_RESPONSE, null)).isFalse();
        assertThat(downloads.record(Source.MARKDOWN_RESPONSE, "../etc/passwd")).isFalse();
        assertThat(downloads.record(Source.MARKDOWN_RESPONSE, "Has Spaces")).isFalse();
        assertThat(downloads.record(Source.MARKDOWN_RESPONSE, "a".repeat(81))).isFalse();
        assertThat(fake.bySource).isEmpty();
    }

    @Test
    void aNewRoleIsRefusedOnceTheCapIsReachedButAKnownOneStillCounts() {
        Fake fake = new Fake();
        RoleDownloads downloads = new RoleDownloads(fake);
        for (int i = 0; i < RoleDownloads.MAX_ROLES; i++) {
            assertThat(downloads.record(Source.MARKDOWN_RESPONSE, "role-" + i)).isTrue();
        }
        assertThat(downloads.record(Source.MARKDOWN_RESPONSE, "one-more")).isFalse();
        assertThat(downloads.record(Source.MARKDOWN_RESPONSE, "role-0")).isTrue();
        assertThat(fake.counts(Source.MARKDOWN_RESPONSE).get("role-0")).isEqualTo(2L);
    }
}
