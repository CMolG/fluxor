package com.javadaba.contexts.fluxor.application;

import com.javadaba.contexts.fluxor.application.InterviewSections.SectionView;
import com.javadaba.contexts.fluxor.domain.FluxorException;
import com.javadaba.contexts.fluxor.domain.Interview;
import com.javadaba.contexts.fluxor.domain.InterviewForm;
import com.javadaba.contexts.fluxor.domain.ports.InterviewRepository;
import com.javadaba.contexts.fluxor.domain.ports.PackRepository;
import jakarta.enterprise.context.ApplicationScoped;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/** Section operations over the same account, form, and answer rows used by the MCP interview. */
@ApplicationScoped
public class InterviewSectionService {

    private static final Set<String> SKIP_REASONS = Set.of(
            "It does not apply to me", "I would rather not say", "I do not know yet");

    private final InterviewService interview;
    private final InterviewRepository answers;

    private final PackRepository packs;

    public InterviewSectionService(InterviewService interview, InterviewRepository answers, PackRepository packs) {
        this.interview = interview;
        this.answers = answers;
        this.packs = packs;
    }

    public InterviewSections.View sections(UUID accountId, String role) {
        return view(accountId, role, interview.form(role));
    }

    public SectionView section(UUID accountId, String role, int number) {
        InterviewForm form = consentedForm(accountId, role);
        return view(accountId, role, form).section(number);
    }

    /** Reads the profile rendered by ceet-core and published by its owner. */
    public Optional<String> publishedRole(UUID accountId, String role, boolean json) {
        String file = json ? "cognitive-profile.json" : "cognitive-profile.md";
        return interview.activeConsent(accountId, role)
                .flatMap(consent -> packs.findFile(accountId, role, Interview.packId(role, consent.subject()),
                        consent.statementVersion(), file));
    }

    public SectionView save(UUID accountId, String role, int number, Map<String, String> drafts) {
        InterviewForm form = consentedForm(accountId, role);
        SectionView section = view(accountId, role, form).section(number);
        if (drafts == null || drafts.isEmpty() || drafts.keySet().stream().anyMatch(id -> section.questions().stream()
                .noneMatch(row -> row.question().id().equals(id)))) {
            throw new FluxorException("invalid_section_answers",
                    "Provide answers keyed by question ID from this section", 422);
        }

        Instant at = Instant.now();
        List<Interview.Answer> changed = new ArrayList<>();
        for (InterviewSections.QuestionView row : section.questions()) {
            String id = row.question().id();
            if (drafts.containsKey(id)) {
                String text = drafts.get(id);
                InterviewService.requireText("text", text);
                if (row.saved() == null || !text.equals(row.saved().text())) {
                    changed.add(Interview.Answer.answered(id, text, at));
                }
            }
        }
        return write(accountId, form, section, changed, at, true);
    }

    public SectionView skip(UUID accountId, String role, int number, String reason, String note) {
        InterviewForm form = consentedForm(accountId, role);
        SectionView section = view(accountId, role, form).section(number);
        if (reason == null || !SKIP_REASONS.contains(reason)) {
            throw new FluxorException("invalid_skip_reason", "Choose one of the three section skip reasons", 422);
        }
        String skipped = note == null || note.isBlank() ? reason : reason + ": " + note.strip();
        InterviewService.requireText("reason", skipped);
        Instant at = Instant.now();
        List<Interview.Answer> remaining = section.questions().stream()
                .filter(row -> row.saved() == null)
                .map(row -> Interview.Answer.skipped(row.question().id(), skipped, at)).toList();
        return write(accountId, form, section, remaining, at, false);
    }

    private SectionView write(UUID accountId, InterviewForm form, SectionView section, List<Interview.Answer> changed,
            Instant at, boolean replace) {
        if (changed.isEmpty()) {
            return section;
        }
        answers.saveAnswers(interview.start(accountId, form).id(), changed, at, replace);
        return view(accountId, form.role(), form).section(section.number());
    }

    private InterviewSections.View view(UUID accountId, String role, InterviewForm form) {
        List<Interview.Answer> saved = answers.findInterview(accountId, role)
                .map(row -> answers.findAnswers(row.id())).orElse(List.of());
        return InterviewSections.of(form, saved);
    }

    private InterviewForm consentedForm(UUID accountId, String role) {
        InterviewForm form = interview.form(role);
        if (interview.activeConsent(accountId, role).isEmpty()) {
            throw new FluxorException("section_not_found", "No interview section is available on this account", 404);
        }
        return form;
    }
}
