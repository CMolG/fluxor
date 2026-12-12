package com.javadaba.platform.mcp;

import org.junit.jupiter.api.Test;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class McpToolNameTest {

    @Test
    void anOperationKeyBecomesAToolNameWithUnderscores() {
        assertThat(McpToolName.fromOperationKey("cards.setCheckpoint")).isEqualTo("cards_setCheckpoint");
    }

    @Test
    void aTableWhoseNamesCollideIsRefused() {
        assertThatThrownBy(() -> McpToolName.requireProjectable(List.of("a.b", "a_b")))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void aKeyWithACharacterAClientRefusesIsRefused() {
        assertThatThrownBy(() -> McpToolName.requireProjectable(List.of("a b")))
                .isInstanceOf(IllegalArgumentException.class);
    }
}
