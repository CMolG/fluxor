package com.javadaba.contexts.fluxor.application;

import com.javadaba.contexts.fluxor.domain.Interview;
import com.javadaba.contexts.fluxor.domain.InterviewForm;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/** card://JAVA-2281: the section pages, the resume point and the questions-left range. */
class InterviewSectionsTest {

    private static final Instant NOW = Instant.parse("2026-11-20T00:00:00Z");

    private static InterviewForm.Question q(String id, boolean required) {
        return new InterviewForm.Question(id, "Prompt " + id, "open", required, 2, List.of());
    }

    private final InterviewForm form = new InterviewForm("ceet-x", "1.0.0", "X", List.of(
            new InterviewForm.Module("core", "Core", false, List.of(
                    new InterviewForm.Section("s1", "How you work", List.of(q("Q1", true), q("Q2", false))),
                    new InterviewForm.Section("s2", "How you decide", List.of(q("Q3", true), q("Q4", true))))),
            new InterviewForm.Module("extra", "Extra", true, List.of(
                    new InterviewForm.Section("s3", "Extras", List.of(q("Q5", false)))))));

    @Test
    void anUntouchedInterviewResumesAtPageOneAndCountsTheRange() {
        InterviewSections.View view = InterviewSections.of(form, List.of());
        assertThat(view.sections()).hasSize(3);
        assertThat(view.resumeAt()).isEqualTo(1);
        assertThat(view.minQuestionsLeft()).isEqualTo(3);
        assertThat(view.maxQuestionsLeft()).isEqualTo(5);
    }

    @Test
    void aFinishedSectionIsSkippedWhenResumingAndAnswersAndSkipsAreCountedApart() {
        InterviewSections.View view = InterviewSections.of(form, List.of(
                Interview.Answer.answered("Q1", "a", NOW), Interview.Answer.skipped("Q2", "not relevant", NOW)));
        assertThat(view.resumeAt()).isEqualTo(2);
        assertThat(view.sections().get(0).answered()).isEqualTo(1);
        assertThat(view.sections().get(0).skipped()).isEqualTo(1);
        assertThat(view.sections().get(0).open()).isZero();
        assertThat(view.sections().get(0).questions().get(1).saved().skippedReason()).isEqualTo("not relevant");
        assertThat(view.maxQuestionsLeft()).isEqualTo(3);
    }

    @Test
    void everyQuestionSavedLeavesNothingToResume() {
        InterviewSections.View view = InterviewSections.of(form, form.questions().stream()
                .map(question -> Interview.Answer.answered(question.id(), "a", NOW)).toList());
        assertThat(view.resumeAt()).isNull();
        assertThat(view.minQuestionsLeft()).isZero();
        assertThat(view.maxQuestionsLeft()).isZero();
    }
}
