package com.javadaba.contexts.fluxor.application;

import com.javadaba.contexts.fluxor.domain.FluxorException;
import com.javadaba.contexts.fluxor.domain.HarnessItem;
import com.javadaba.contexts.fluxor.domain.HarnessItemKind;
import com.javadaba.contexts.fluxor.domain.HarnessProject;
import com.javadaba.contexts.fluxor.domain.HarnessProjectItem;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** card://JAVA-2325: a deploy that seeds a newer market row moves the projects that follow the item. */
class HarnessFollowServiceTest {

    private final FakeHarnessRepository repo = new FakeHarnessRepository();
    private final HarnessService harness = new HarnessService(repo, new FakeOfficiumProjects());
    private final HarnessFollowService follow = new HarnessFollowService(repo, repo);
    private final UUID account = UUID.randomUUID();
    private final List<String> infos = new ArrayList<>();
    private final List<String> warns = new ArrayList<>();
    private HarnessProject project;

    @BeforeEach
    void setUp() {
        repo.addItem(market("autoloop", 1, "1.27.0"));
        repo.addItem(market("backlog", 1, "1.50.0"));
        repo.addItem(market("english", 1, "1.0.0"));
        repo.addItem(market("locked", 1, "1.0.0"));
        project = harness.createProject(account, "javadaba", null);
        put(change("autoloop", null, true), change("backlog", null, true), change("english", null, null),
                change("locked", null, true));
    }

    private void put(HarnessService.ItemChange... changes) {
        long revision = harness.project(account, project.id()).project().revision();
        harness.update(account, project.id(), revision, List.of(changes), List.of());
    }

    private static HarnessService.ItemChange change(String key, Integer version, Boolean follow) {
        return new HarnessService.ItemChange(key, version, null, follow);
    }

    private static HarnessItem market(String key, int version, String marketVersion) {
        return new HarnessItem(key, version, HarnessItemKind.SKILL, key, "", "body\n", Map.of(), "test",
                marketVersion, null);
    }

    private HarnessFollowService.Result run() {
        return follow.catchUp(infos::add, warns::add);
    }

    private Map<String, Integer> versions() {
        Map<String, Integer> out = new java.util.TreeMap<>();
        repo.findProjectItems(project.id()).stream().filter(HarnessProjectItem::active)
                .forEach(i -> out.put(i.itemKey(), i.itemVersion()));
        return out;
    }

    @Test
    void aNewerRowMovesOnlyWhatFollowsItInOneRevision() {
        repo.addItem(market("autoloop", 2, "1.28.2"));
        repo.addItem(market("english", 2, "1.1.0"));
        long before = repo.findProject(project.id()).orElseThrow().revision();

        assertThat(run()).isEqualTo(new HarnessFollowService.Result(1, 1, 0));

        assertThat(versions()).containsEntry("autoloop", 2).containsEntry("backlog", 1)
                .containsEntry("english", 1).containsEntry("locked", 1);
        assertThat(repo.findProject(project.id()).orElseThrow().revision()).isEqualTo(before + 1);
        assertThat(infos).anyMatch(l -> l.contains("autoloop:1->2(1.28.2)"))
                .anyMatch(l -> l.contains("done projects=1"));
    }

    @Test
    void aSecondRunChangesNothing() {
        repo.addItem(market("autoloop", 2, "1.28.2"));
        run();
        long revision = repo.findProject(project.id()).orElseThrow().revision();

        assertThat(run()).isEqualTo(new HarnessFollowService.Result(0, 0, 0));
        assertThat(repo.findProject(project.id()).orElseThrow().revision()).isEqualTo(revision);
    }

    @Test
    void aNewestRowWithALowerMarketVersionIsHeldAndLogged() {
        repo.addItem(market("autoloop", 2, "1.28.1"));
        run();
        repo.addItem(market("autoloop", 3, "1.26.3"));

        assertThat(run()).isEqualTo(new HarnessFollowService.Result(0, 0, 1));
        assertThat(versions()).containsEntry("autoloop", 2);
        assertThat(warns).singleElement().asString().contains("autoloop").contains("older market version");
    }

    @Test
    void aVersionPinsAndStopsFollowing() {
        put(change("autoloop", 1, null));
        repo.addItem(market("autoloop", 2, "1.28.2"));

        assertThat(run().moved()).isZero();
        assertThat(versions()).containsEntry("autoloop", 1);
    }

    @Test
    void followWithAVersionIsRefused() {
        assertThatThrownBy(() -> put(change("autoloop", 1, true))).isInstanceOf(FluxorException.class)
                .hasMessageContaining("exclusive");
    }

    @Test
    void aPutWithNoFollowLeavesAMarketItemPinned() {
        put(change("autoloop", null, null));
        repo.addItem(market("autoloop", 2, "1.28.2"));

        assertThat(run().moved()).isZero();
    }

    @Test
    void marketVersionsCompareNumerically() {
        assertThat(HarnessFollowService.below("1.9.0", "1.10.0")).isTrue();
        assertThat(HarnessFollowService.below("1.28.2", "1.28.2")).isFalse();
        assertThat(HarnessFollowService.below(null, "1.0.0")).isFalse();
    }
}
