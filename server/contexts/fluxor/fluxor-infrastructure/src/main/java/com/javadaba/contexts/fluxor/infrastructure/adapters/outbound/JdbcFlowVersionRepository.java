package com.javadaba.contexts.fluxor.infrastructure.adapters.outbound;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.javadaba.contexts.fluxor.domain.FlowVersion;
import com.javadaba.contexts.fluxor.domain.ports.FlowVersionRepository;
import jakarta.enterprise.context.ApplicationScoped;

import javax.sql.DataSource;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** Released flow versions (JAVA-2403): insert and read, never update. */
@ApplicationScoped
public class JdbcFlowVersionRepository implements FlowVersionRepository {

    private final DataSource dataSource;
    private final ObjectMapper objectMapper;

    public JdbcFlowVersionRepository(DataSource dataSource, ObjectMapper objectMapper) {
        this.dataSource = dataSource;
        this.objectMapper = objectMapper;
    }

    @Override
    public FlowVersion release(UUID flowId, String name, Map<String, Object> definition,
            Map<String, Object> canvas, Instant releasedAt) {
        // The number is taken in the insert itself: two releases at once collide on the primary key and one fails.
        String sql = "insert into fluxor_flow_version (flow_id, number, name, definition, canvas, released_at) "
                + "select ?, coalesce(max(number), 0) + 1, ?, ?::jsonb, ?::jsonb, ? from fluxor_flow_version "
                + "where flow_id = ? returning number";
        try (Connection connection = dataSource.getConnection();
                PreparedStatement statement = connection.prepareStatement(sql)) {
            statement.setObject(1, flowId);
            statement.setString(2, name);
            statement.setString(3, write(definition));
            statement.setString(4, write(canvas));
            statement.setTimestamp(5, Timestamp.from(releasedAt));
            statement.setObject(6, flowId);
            try (ResultSet rs = statement.executeQuery()) {
                rs.next();
                return new FlowVersion(flowId, rs.getInt(1), name, definition, canvas, releasedAt);
            }
        } catch (SQLException ex) {
            throw new IllegalStateException("Unable to release fluxor flow version", ex);
        }
    }

    @Override
    public List<FlowVersion> list(UUID flowId) {
        List<FlowVersion> result = new ArrayList<>();
        try (Connection connection = dataSource.getConnection();
                PreparedStatement statement = connection.prepareStatement(
                        "select number, name, definition, canvas, released_at from fluxor_flow_version "
                                + "where flow_id = ? order by number desc")) {
            statement.setObject(1, flowId);
            try (ResultSet rs = statement.executeQuery()) {
                while (rs.next()) {
                    result.add(new FlowVersion(flowId, rs.getInt("number"), rs.getString("name"),
                            read(rs.getString("definition")), read(rs.getString("canvas")),
                            rs.getTimestamp("released_at").toInstant()));
                }
            }
        } catch (SQLException ex) {
            throw new IllegalStateException("Unable to list fluxor flow versions", ex);
        }
        return result;
    }

    private String write(Map<String, Object> value) {
        try {
            return value == null ? null : objectMapper.writeValueAsString(value);
        } catch (Exception ex) {
            throw new IllegalStateException("Unable to serialize flow JSON", ex);
        }
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> read(String json) {
        try {
            return json == null ? null : objectMapper.readValue(json, Map.class);
        } catch (Exception ex) {
            throw new IllegalStateException("Unable to deserialize flow JSON", ex);
        }
    }
}
