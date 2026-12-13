package email.powerbox.android

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

enum class PowerboxThemeId(val accent: Color) {
    Cobalt(Color(0xFF3A2DF0)),
    Amethyst(Color(0xFF6B35A8)),
    Ocean(Color(0xFF0B7C99)),
    Forest(Color(0xFF1F7A4A)),
    Ember(Color(0xFFC2410C)),
    Rose(Color(0xFFC0265E)),
    Graphite(Color(0xFF27272A)),
}

data class ConversationItem(
    val threadId: String,
    val address: String,
    val sender: String,
    val subject: String,
    val snippet: String,
    val unread: Boolean,
    val starred: Boolean,
    val messageCount: Long,
    val assignee: String? = null,
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PowerboxInboxScreen(
    conversations: List<ConversationItem>,
    searchQuery: String,
    theme: PowerboxThemeId = PowerboxThemeId.Cobalt,
    onSearchChange: (String) -> Unit,
    onSelectThread: (String) -> Unit,
    onCompose: () -> Unit,
) {
    MaterialTheme(
        colorScheme = lightColorScheme(primary = theme.accent)
    ) {
        Scaffold(
            topBar = {
                TopAppBar(
                    title = { Text("Inbox", fontWeight = FontWeight.Bold) },
                )
            },
            floatingActionButton = {
                ExtendedFloatingActionButton(
                    onClick = onCompose,
                    containerColor = theme.accent,
                    contentColor = Color.White,
                    shape = RoundedCornerShape(14.dp),
                ) {
                    Text("Compose", fontWeight = FontWeight.SemiBold)
                }
            },
        ) { padding ->
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding)
                    .padding(horizontal = 12.dp),
            ) {
                OutlinedTextField(
                    value = searchQuery,
                    onValueChange = onSearchChange,
                    placeholder = { Text("Search mail (FTS5)…") },
                    singleLine = true,
                    shape = RoundedCornerShape(24.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 8.dp),
                )
                LazyColumn(
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                    modifier = Modifier.fillMaxSize(),
                ) {
                    items(conversations, key = { it.threadId }) { conv ->
                        Row(
                            verticalAlignment = Alignment.Top,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .clickable { onSelectThread(conv.threadId) }
                                .padding(12.dp),
                        ) {
                            Box(
                                contentAlignment = Alignment.Center,
                                modifier = Modifier
                                    .size(38.dp)
                                    .clip(CircleShape)
                                    .background(theme.accent.copy(alpha = 0.14f)),
                            ) {
                                Text(
                                    text = conv.sender.firstOrNull()?.uppercase() ?: "?",
                                    color = theme.accent,
                                    fontWeight = FontWeight.SemiBold,
                                )
                            }
                            Column(modifier = Modifier.weight(1f)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(
                                        text = conv.sender,
                                        fontWeight = if (conv.unread) FontWeight.Bold else FontWeight.Medium,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    if (conv.unread) {
                                        Box(
                                            modifier = Modifier
                                                .size(8.dp)
                                                .clip(CircleShape)
                                                .background(theme.accent)
                                        )
                                    }
                                }
                                Text(
                                    text = conv.subject,
                                    fontWeight = if (conv.unread) FontWeight.SemiBold else FontWeight.Normal,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = conv.snippet,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}
