package com.javadaba.contexts.fluxor.application;

import com.javadaba.contexts.fluxor.domain.FluxorException;
import com.javadaba.contexts.fluxor.domain.Interview;
import com.javadaba.contexts.fluxor.domain.InterviewForm;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.function.Function;
import java.util.stream.Collectors;

/**
 * The interview as one page per section (card://JAVA-2281): each section's questions with what is
 * saved, where the person resumes, and how many questions are left, counted from the form and never
 * hardcoded. A pure view over the form and the saved answers, so the same numbers serve the MCP tool.
 */
public final class InterviewSections {

    private InterviewSections() {
    }

    public static View of(InterviewForm form, List<Interview.Answer> saved) {
        Map<String, Interview.Answer> byQuestion = saved.stream()
                .collect(Collectors.toMap(Interview.Answer::questionId, Function.identity()));
        List<SectionView> sections = new ArrayList<>();
        int resumeAt = -1;
        int requiredLeft = 0;
        int allLeft = 0;
        for (InterviewForm.Module module : form.modules()) {
            for (InterviewForm.Section section : module.sections()) {
                int answered = 0;
                int skipped = 0;
                List<QuestionView> questions = new ArrayList<>();
                for (InterviewForm.Question question : section.questions()) {
                    Interview.Answer row = byQuestion.get(question.id());
                    if (row == null) {
                        allLeft++;
                        requiredLeft += question.required() ? 1 : 0;
                    } else if (row.isAnswered()) {
                        answered++;
                    } else {
                        skipped++;
                    }
                    questions.add(new QuestionView(question, row));
                }
                int open = questions.size() - answered - skipped;
                if (open > 0 && resumeAt < 0) {
                    resumeAt = sections.size() + 1;
                }
                sections.add(new SectionView(sections.size() + 1, section.id(), section.title(), module.title(),
                        module.optional(), answered, skipped, open, questions));
            }
        }
        return new View(sections, resumeAt < 0 ? null : resumeAt, requiredLeft, allLeft);
    }

    /** A question with the person's row on it: null while open, a text when answered, a reason when skipped. */
    public record QuestionView(InterviewForm.Question question, Interview.Answer saved) {
    }

    /** {@code number} is the page, 1-based; {@code open} counts the questions neither answered nor skipped. */
    public record SectionView(int number, String id, String title, String module, boolean optional, int answered,
            int skipped, int open, List<QuestionView> questions) {
    }

    /** {@code resumeAt} is the first page with an open question, null when every page is done. */
    public record View(List<SectionView> sections, Integer resumeAt, int minQuestionsLeft, int maxQuestionsLeft) {
        public SectionView section(int number) {
            if (number < 1 || number > sections.size()) {
                throw new FluxorException("section_not_found", "No interview section " + number, 404);
            }
            return sections.get(number - 1);
        }
    }
}
