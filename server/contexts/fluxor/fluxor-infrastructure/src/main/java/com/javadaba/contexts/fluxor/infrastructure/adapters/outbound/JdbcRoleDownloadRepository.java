package com.javadaba.contexts.fluxor.infrastructure.adapters.outbound;

import com.javadaba.contexts.fluxor.domain.ports.RoleDownloadRepository;
import jakarta.enterprise.context.ApplicationScoped;

import javax.sql.DataSource;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.LinkedHashMap;
import java.util.Map;

/** card://JAVA-2282. One row per role id; the count moves in one atomic upsert. */
@ApplicationScoped
public class JdbcRoleDownloadRepository implements RoleDownloadRepository {

    private final DataSource dataSource;

    public JdbcRoleDownloadRepository(DataSource dataSource) {
        this.dataSource = dataSource;
    }

    private static String table(Source source) {
        return switch (source) {
            case CATALOG_CLICK -> "fluxor_role_download";
            case MARKDOWN_RESPONSE -> "fluxor_role_markdown_download";
        };
    }

    @Override
    public boolean increment(Source source, String roleId, int maxRoles) {
        String table = table(source);
        String sql = """
                insert into %1$s (role_id, downloads)
                select ?, 1 where exists (select 1 from %1$s where role_id = ?)
                    or (select count(*) from %1$s) < ?
                on conflict (role_id) do update set downloads = %1$s.downloads + 1
                """.formatted(table);
        try (Connection connection = dataSource.getConnection();
                PreparedStatement statement = connection.prepareStatement(sql)) {
            statement.setString(1, roleId);
            statement.setString(2, roleId);
            statement.setInt(3, maxRoles);
            return statement.executeUpdate() > 0;
        } catch (SQLException e) {
            throw new IllegalStateException("Could not count the download", e);
        }
    }

    @Override
    public Map<String, Long> counts(Source source) {
        try (Connection connection = dataSource.getConnection();
                PreparedStatement statement = connection.prepareStatement(
                        "select role_id, downloads from " + table(source) + " order by role_id");
                ResultSet rows = statement.executeQuery()) {
            Map<String, Long> counts = new LinkedHashMap<>();
            while (rows.next()) {
                counts.put(rows.getString(1), rows.getLong(2));
            }
            return counts;
        } catch (SQLException e) {
            throw new IllegalStateException("Could not read the download counts", e);
        }
    }
}
