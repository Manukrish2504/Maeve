import sqlite3
import sys  # diagnostics go to stderr: stdout is the MCP protocol stream
from datetime import datetime
from dataclasses import dataclass
from typing import Optional, List, Tuple
import os.path
import re
import subprocess
from urllib.parse import quote
import requests
import json
import audio

# Maeve (PATCHES.md): the bridge's store dir, REST port and shared secret come from the environment Maeve Core passes to this connector.
_STORE_DIR = os.environ.get("WA_STORE_DIR") or os.environ.get("MAEVE_WA_STORE") or os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'whatsapp-bridge', 'store')
MESSAGES_DB_PATH = os.environ.get("MESSAGES_DB_PATH") or os.path.join(_STORE_DIR, 'messages.db')
WHATSAPP_API_BASE_URL = os.environ.get("WHATSAPP_API_BASE_URL") or f"http://127.0.0.1:{os.environ.get('WA_PORT') or os.environ.get('MAEVE_WA_PORT') or '8080'}/api"
API_HEADERS = {"X-Maeve-Secret": os.environ.get("WA_API_SECRET") or os.environ.get("MAEVE_WA_SECRET") or ""}

# ───────────── Maeve (PATCHES.md): LID ↔ phone and contact names from the bridge's whatsapp.db (read-only) ─────────────
def _wa_db() -> str:
    return os.path.join(os.path.dirname(MESSAGES_DB_PATH), 'whatsapp.db')


def _digits(s: Optional[str]) -> str:
    return re.sub(r'\D', '', s or '')


def _user(jid: str) -> str:
    return (jid or '').split('@')[0].split(':')[0]


class Directory:
    """whatsmeow_lid_map + whatsmeow_contacts, loaded per call (a few thousand rows). Names are keyed by phone digits when the
    LID map knows the phone, else by the LID digits; per person: full_name, else push_name, else business_name, else first_name."""

    def __init__(self):
        self.lid2pn: dict = {}
        self.names: dict = {}
        self.jids: dict = {}  # person key → the JID to address them by (phone JID when known, else LID JID)
        path = _wa_db()
        if not os.path.exists(path):
            return
        conn = None
        try:
            conn = sqlite3.connect(f"file:{quote(path)}?mode=ro", uri=True)
            self.lid2pn = {str(l): str(p) for l, p in conn.execute("SELECT lid, pn FROM whatsmeow_lid_map")}
            best: dict = {}
            for jid, full, push, biz, first in conn.execute("SELECT their_jid, full_name, push_name, business_name, first_name FROM whatsmeow_contacts"):
                key = self.key(jid)
                self.jids.setdefault(key, f"{key}@s.whatsapp.net" if jid.endswith('@s.whatsapp.net') or _user(jid) in self.lid2pn else jid)
                for rank, n in enumerate((full, push, biz, first)):
                    if n and n.strip():
                        if key not in best or rank < best[key][0]:
                            best[key] = (rank, n.strip())
                        break
            self.names = {k: v[1] for k, v in best.items()}
        except sqlite3.Error:
            pass
        finally:
            if conn is not None:
                conn.close()
        self.pn2lid = {p: l for l, p in self.lid2pn.items()}

    def key(self, jid_or_user: str) -> str:
        """Person key: phone digits when known, else the LID/user digits. A bare user part is a LID when the LID map knows it."""
        u = _user(jid_or_user)
        return self.lid2pn.get(u, u) if (jid_or_user.endswith('@lid') or '@' not in jid_or_user) else u

    def phone(self, jid_or_user: str) -> Optional[str]:
        if (jid_or_user or '').endswith('@g.us'):
            return None
        u = _user(jid_or_user)
        if jid_or_user.endswith('@lid') or ('@' not in jid_or_user and u in self.lid2pn):
            return self.lid2pn.get(u)
        return u if u.isdigit() else None

    def name(self, jid_or_user: str) -> Optional[str]:
        return self.names.get(self.key(jid_or_user))

    def spellings(self, jid_or_user: str) -> List[str]:
        """Every way the bridge may have stored this person: bare digits and full JIDs, phone and LID."""
        u = _user(jid_or_user)
        pn = self.phone(jid_or_user) or (u if u.isdigit() and u not in self.lid2pn else None)
        lid = u if u in self.lid2pn else (self.pn2lid.get(pn) if pn else None)
        out = [jid_or_user, u]
        if pn:
            out += [pn, f"{pn}@s.whatsapp.net"]
        if lid:
            out += [lid, f"{lid}@lid"]
        return list(dict.fromkeys(x for x in out if x))

    def label(self, jid: str, stored_name: Optional[str] = None) -> str:
        """`Name (+phone)` for people, the stored name for groups; a stored name that is only digits is not a name."""
        if jid.endswith('@g.us'):
            return stored_name or jid
        stored = stored_name if stored_name and _digits(stored_name) != stored_name.strip() else None
        name, phone = self.name(jid) or stored, self.phone(jid)
        if name and phone:
            return f"{name} (+{phone})"
        return name or (f"+{phone}" if phone else jid)


def _existing_chat(cursor, jids: List[str]) -> Optional[str]:
    jids = [j for j in jids if '@' in j]
    if not jids:
        return None
    row = cursor.execute(f"SELECT jid FROM chats WHERE jid IN ({','.join('?' * len(jids))}) ORDER BY last_message_time DESC LIMIT 1", jids).fetchone()
    return row[0] if row else None


def resolve_recipient(recipient: str) -> str:
    """Maeve: send to the JID the person's chat already uses — a phone number (or phone JID) whose only direct chat is the
    `@lid` chat goes to that LID JID; LID and group JIDs pass through unchanged."""
    r = (recipient or '').strip()
    if r.endswith('@lid') or r.endswith('@g.us') or ('@' in r and not r.endswith('@s.whatsapp.net')):
        return r
    pn = _digits(_user(r))
    if not pn:
        return r
    d = Directory()
    lid = d.pn2lid.get(pn)
    if not lid:
        return r
    try:
        conn = sqlite3.connect(MESSAGES_DB_PATH)
        try:
            cur = conn.cursor()
            if _existing_chat(cur, [f"{pn}@s.whatsapp.net"]):
                return r
            return f"{lid}@lid" if _existing_chat(cur, [f"{lid}@lid"]) else r
        finally:
            conn.close()
    except sqlite3.Error:
        return r


@dataclass
class Message:
    timestamp: datetime
    sender: str
    content: str
    is_from_me: bool
    chat_jid: str
    id: str
    chat_name: Optional[str] = None
    media_type: Optional[str] = None

@dataclass
class Chat:
    jid: str
    name: Optional[str]
    last_message_time: Optional[datetime]
    last_message: Optional[str] = None
    last_sender: Optional[str] = None
    last_is_from_me: Optional[bool] = None

    @property
    def is_group(self) -> bool:
        """Determine if chat is a group based on JID pattern."""
        return self.jid.endswith("@g.us")

@dataclass
class Contact:
    phone_number: str
    name: Optional[str]
    jid: str


def _chat(row, d: "Directory") -> "Chat":
    """A chats row (jid, name, last_message_time, last_message, last_sender, last_is_from_me) with Maeve's resolved name."""
    return Chat(
        jid=row[0],
        name=d.label(row[0], row[1]),
        last_message_time=datetime.fromisoformat(row[2]) if row[2] else None,
        last_message=row[3],
        last_sender=d.label(row[4]) if row[4] and not row[5] else row[4],
        last_is_from_me=row[5],
    )

@dataclass
class MessageContext:
    message: Message
    before: List[Message]
    after: List[Message]

def get_sender_name(sender_jid: str, d: Optional["Directory"] = None) -> str:
    # Maeve: the contact directory first (LID or phone sender → "Name (+phone)"), the chats table only as a fallback
    d = d or Directory()
    if d.name(sender_jid):
        return d.label(sender_jid if '@' in sender_jid else (f"{sender_jid}@lid" if sender_jid in d.lid2pn else f"{sender_jid}@s.whatsapp.net"))
    try:
        conn = sqlite3.connect(MESSAGES_DB_PATH)
        cursor = conn.cursor()
        
        # First try matching by exact JID
        cursor.execute("""
            SELECT name
            FROM chats
            WHERE jid = ?
            LIMIT 1
        """, (sender_jid,))
        
        result = cursor.fetchone()
        
        # If no result, try looking for the number within JIDs
        if not result:
            # Extract the phone number part if it's a JID
            if '@' in sender_jid:
                phone_part = sender_jid.split('@')[0]
            else:
                phone_part = sender_jid
                
            cursor.execute("""
                SELECT name
                FROM chats
                WHERE jid LIKE ?
                LIMIT 1
            """, (f"%{phone_part}%",))
            
            result = cursor.fetchone()
        
        if result and result[0]:
            return result[0]
        else:
            return sender_jid
        
    except sqlite3.Error as e:
        print(f"Database error while getting sender name: {e}", file=sys.stderr)
        return sender_jid
    finally:
        if 'conn' in locals():
            conn.close()

def format_message(message: Message, show_chat_info: bool = True, d: Optional["Directory"] = None) -> None:
    """Print a single message with consistent formatting."""
    output = ""
    d = d or Directory()
    chat_name = d.label(message.chat_jid, message.chat_name) if message.chat_jid else message.chat_name
    if show_chat_info and chat_name:
        output += f"[{message.timestamp:%Y-%m-%d %H:%M:%S}] Chat: {chat_name} "
    else:
        output += f"[{message.timestamp:%Y-%m-%d %H:%M:%S}] "
        
    content_prefix = ""
    if hasattr(message, 'media_type') and message.media_type:
        content_prefix = f"[{message.media_type} - Message ID: {message.id} - Chat JID: {message.chat_jid}] "
    
    try:
        sender_name = get_sender_name(message.sender, d) if not message.is_from_me else "Me"
        output += f"From: {sender_name}: {content_prefix}{message.content}\n"
    except Exception as e:
        print(f"Error formatting message: {e}", file=sys.stderr)
    return output

def format_messages_list(messages: List[Message], show_chat_info: bool = True) -> None:
    output = ""
    if not messages:
        output += "No messages to display."
        return output
    
    d = Directory()
    for message in messages:
        output += format_message(message, show_chat_info, d)
    return output

def list_messages(
    after: Optional[str] = None,
    before: Optional[str] = None,
    sender_phone_number: Optional[str] = None,
    chat_jid: Optional[str] = None,
    query: Optional[str] = None,
    limit: int = 20,
    page: int = 0,
    include_context: bool = True,
    context_before: int = 1,
    context_after: int = 1
) -> List[Message]:
    """Get messages matching the specified criteria with optional context."""
    try:
        conn = sqlite3.connect(MESSAGES_DB_PATH)
        cursor = conn.cursor()
        
        # Build base query
        query_parts = ["SELECT messages.timestamp, messages.sender, chats.name, messages.content, messages.is_from_me, chats.jid, messages.id, messages.media_type FROM messages"]
        query_parts.append("JOIN chats ON messages.chat_jid = chats.jid")
        where_clauses = []
        params = []
        
        # Add filters
        if after:
            try:
                after = datetime.fromisoformat(after)
            except ValueError:
                raise ValueError(f"Invalid date format for 'after': {after}. Please use ISO-8601 format.")
            
            where_clauses.append("messages.timestamp > ?")
            params.append(after)

        if before:
            try:
                before = datetime.fromisoformat(before)
            except ValueError:
                raise ValueError(f"Invalid date format for 'before': {before}. Please use ISO-8601 format.")
            
            where_clauses.append("messages.timestamp < ?")
            params.append(before)

        # Maeve: a person may be stored under their phone or their LID (bare digits or full JID) — match every spelling
        if sender_phone_number:
            who = Directory().spellings(_digits(sender_phone_number) or sender_phone_number)
            where_clauses.append(f"messages.sender IN ({','.join('?' * len(who))})")
            params.extend(who)
            
        if chat_jid:
            jids = [j for j in Directory().spellings(chat_jid) if '@' in j] if not chat_jid.endswith('@g.us') else [chat_jid]
            where_clauses.append(f"messages.chat_jid IN ({','.join('?' * len(jids))})")
            params.extend(jids)
            
        if query:
            where_clauses.append("LOWER(messages.content) LIKE LOWER(?)")
            params.append(f"%{query}%")
            
        if where_clauses:
            query_parts.append("WHERE " + " AND ".join(where_clauses))
            
        # Add pagination
        offset = page * limit
        query_parts.append("ORDER BY messages.timestamp DESC")
        query_parts.append("LIMIT ? OFFSET ?")
        params.extend([limit, offset])
        
        cursor.execute(" ".join(query_parts), tuple(params))
        messages = cursor.fetchall()
        
        result = []
        for msg in messages:
            message = Message(
                timestamp=datetime.fromisoformat(msg[0]),
                sender=msg[1],
                chat_name=msg[2],
                content=msg[3],
                is_from_me=msg[4],
                chat_jid=msg[5],
                id=msg[6],
                media_type=msg[7]
            )
            result.append(message)
            
        if include_context and result:
            # Add context for each message
            messages_with_context = []
            for msg in result:
                context = get_message_context(msg.id, context_before, context_after)
                messages_with_context.extend(context.before)
                messages_with_context.append(context.message)
                messages_with_context.extend(context.after)
            
            return format_messages_list(messages_with_context, show_chat_info=True)
            
        # Format and display messages without context
        return format_messages_list(result, show_chat_info=True)    
        
    except sqlite3.Error as e:
        print(f"Database error: {e}", file=sys.stderr)
        return []
    finally:
        if 'conn' in locals():
            conn.close()


def get_message_context(
    message_id: str,
    before: int = 5,
    after: int = 5
) -> MessageContext:
    """Get context around a specific message."""
    try:
        conn = sqlite3.connect(MESSAGES_DB_PATH)
        cursor = conn.cursor()
        
        # Get the target message first
        cursor.execute("""
            SELECT messages.timestamp, messages.sender, chats.name, messages.content, messages.is_from_me, chats.jid, messages.id, messages.chat_jid, messages.media_type
            FROM messages
            JOIN chats ON messages.chat_jid = chats.jid
            WHERE messages.id = ?
        """, (message_id,))
        msg_data = cursor.fetchone()
        
        if not msg_data:
            raise ValueError(f"Message with ID {message_id} not found")
            
        target_message = Message(
            timestamp=datetime.fromisoformat(msg_data[0]),
            sender=msg_data[1],
            chat_name=msg_data[2],
            content=msg_data[3],
            is_from_me=msg_data[4],
            chat_jid=msg_data[5],
            id=msg_data[6],
            media_type=msg_data[8]
        )
        
        # Get messages before
        cursor.execute("""
            SELECT messages.timestamp, messages.sender, chats.name, messages.content, messages.is_from_me, chats.jid, messages.id, messages.media_type
            FROM messages
            JOIN chats ON messages.chat_jid = chats.jid
            WHERE messages.chat_jid = ? AND messages.timestamp < ?
            ORDER BY messages.timestamp DESC
            LIMIT ?
        """, (msg_data[7], msg_data[0], before))
        
        before_messages = []
        for msg in cursor.fetchall():
            before_messages.append(Message(
                timestamp=datetime.fromisoformat(msg[0]),
                sender=msg[1],
                chat_name=msg[2],
                content=msg[3],
                is_from_me=msg[4],
                chat_jid=msg[5],
                id=msg[6],
                media_type=msg[7]
            ))
        
        # Get messages after
        cursor.execute("""
            SELECT messages.timestamp, messages.sender, chats.name, messages.content, messages.is_from_me, chats.jid, messages.id, messages.media_type
            FROM messages
            JOIN chats ON messages.chat_jid = chats.jid
            WHERE messages.chat_jid = ? AND messages.timestamp > ?
            ORDER BY messages.timestamp ASC
            LIMIT ?
        """, (msg_data[7], msg_data[0], after))
        
        after_messages = []
        for msg in cursor.fetchall():
            after_messages.append(Message(
                timestamp=datetime.fromisoformat(msg[0]),
                sender=msg[1],
                chat_name=msg[2],
                content=msg[3],
                is_from_me=msg[4],
                chat_jid=msg[5],
                id=msg[6],
                media_type=msg[7]
            ))
        
        return MessageContext(
            message=target_message,
            before=before_messages,
            after=after_messages
        )
        
    except sqlite3.Error as e:
        print(f"Database error: {e}", file=sys.stderr)
        raise
    finally:
        if 'conn' in locals():
            conn.close()


def list_chats(
    query: Optional[str] = None,
    limit: int = 20,
    page: int = 0,
    include_last_message: bool = True,
    sort_by: str = "last_active"
) -> List[Chat]:
    """Get chats matching the specified criteria."""
    try:
        conn = sqlite3.connect(MESSAGES_DB_PATH)
        cursor = conn.cursor()
        
        # Build base query
        query_parts = ["""
            SELECT 
                chats.jid,
                chats.name,
                chats.last_message_time,
                messages.content as last_message,
                messages.sender as last_sender,
                messages.is_from_me as last_is_from_me
            FROM chats
        """]
        
        if include_last_message:
            query_parts.append("""
                LEFT JOIN messages ON chats.jid = messages.chat_jid 
                AND chats.last_message_time = messages.timestamp
            """)
            
        where_clauses = []
        params = []
        
        d = Directory()
        if query:
            # Maeve: also chats whose person matches by resolved name (LID chats are stored under their number)
            named = [j for k, n in d.names.items() if query.lower() in n.lower() for j in d.spellings(k) if '@' in j]
            where_clauses.append(f"(LOWER(chats.name) LIKE LOWER(?) OR chats.jid LIKE ?{' OR chats.jid IN (' + ','.join('?' * len(named)) + ')' if named else ''})")
            params.extend([f"%{query}%", f"%{query}%", *named])
            
        if where_clauses:
            query_parts.append("WHERE " + " AND ".join(where_clauses))
            
        # Add sorting
        order_by = "chats.last_message_time DESC" if sort_by == "last_active" else "chats.name"
        query_parts.append(f"ORDER BY {order_by}")
        
        # Add pagination
        offset = (page ) * limit
        query_parts.append("LIMIT ? OFFSET ?")
        params.extend([limit, offset])
        
        cursor.execute(" ".join(query_parts), tuple(params))
        chats = cursor.fetchall()
        
        return [_chat(c, d) for c in chats]
        
    except sqlite3.Error as e:
        print(f"Database error: {e}", file=sys.stderr)
        return []
    finally:
        if 'conn' in locals():
            conn.close()


def _address_book(pattern: str) -> List[Tuple[str, str]]:
    """Maeve: (jid, name) rows of whatsapp.db's whatsmeow_contacts matching a LIKE pattern on a name or the number (read-only)."""
    path = os.path.join(os.path.dirname(MESSAGES_DB_PATH), 'whatsapp.db')
    if not os.path.exists(path):
        return []
    conn = None
    try:
        conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        return conn.execute("""
            SELECT their_jid, COALESCE(NULLIF(full_name, ''), NULLIF(first_name, ''), NULLIF(business_name, ''), NULLIF(push_name, ''))
            FROM whatsmeow_contacts
            WHERE their_jid LIKE '%@s.whatsapp.net'
              AND (LOWER(full_name) LIKE LOWER(?) OR LOWER(first_name) LIKE LOWER(?) OR LOWER(push_name) LIKE LOWER(?) OR their_jid LIKE ?)
            ORDER BY 2, 1
            LIMIT 50
        """, (pattern, pattern, pattern, pattern)).fetchall()
    except sqlite3.Error:
        return []
    finally:
        if conn is not None:
            conn.close()


def search_contacts(query: str) -> List[Contact]:
    """Search contacts by name or phone number (Maeve: resolved names, LID and phone chats alike, plus the address book)."""
    q = (query or '').strip().lower()
    qd = _digits(query) if len(_digits(query)) >= 3 else ''
    d = Directory()
    people: dict = {}

    def add(jid: str, stored: Optional[str]) -> None:
        if jid.endswith('@g.us') or '@' not in jid:
            return
        key = d.key(jid)
        if key in people:
            return
        label = d.label(jid, stored)
        phone = d.phone(jid)
        if (q and q in label.lower()) or (qd and (qd in (phone or '') or qd in _user(jid))):
            people[key] = Contact(phone_number=phone or _user(jid), name=label, jid=jid)

    try:
        conn = sqlite3.connect(MESSAGES_DB_PATH)
        try:
            # existing chats first, newest first, so a person's JID is the one their chat uses
            for jid, name in conn.execute("SELECT jid, name FROM chats WHERE jid NOT LIKE '%@g.us' ORDER BY last_message_time DESC"):
                add(jid, name)
        finally:
            conn.close()
    except sqlite3.Error as e:
        print(f"Database error: {e}", file=sys.stderr)
    # then the phone's address book (whatsmeow_contacts): people with no chat yet, under their phone JID when known
    for key in d.names:
        add(d.jids.get(key, f"{key}@s.whatsapp.net"), None)
    return list(people.values())[:50]


def get_contact_chats(jid: str, limit: int = 20, page: int = 0) -> List[Chat]:
    """Get all chats involving the contact.
    
    Args:
        jid: The contact's JID to search for
        limit: Maximum number of chats to return (default 20)
        page: Page number for pagination (default 0)
    """
    d = Directory()
    who = d.spellings(jid)
    try:
        conn = sqlite3.connect(MESSAGES_DB_PATH)
        cursor = conn.cursor()
        
        cursor.execute("""
            SELECT DISTINCT
                c.jid,
                c.name,
                c.last_message_time,
                m.content as last_message,
                m.sender as last_sender,
                m.is_from_me as last_is_from_me
            FROM chats c
            JOIN messages m ON c.jid = m.chat_jid
            WHERE m.sender IN ({q}) OR c.jid IN ({q})
            ORDER BY c.last_message_time DESC
            LIMIT ? OFFSET ?
        """.format(q=','.join('?' * len(who))), (*who, *who, limit, page * limit))
        
        return [_chat(c, d) for c in cursor.fetchall()]
        
    except sqlite3.Error as e:
        print(f"Database error: {e}", file=sys.stderr)
        return []
    finally:
        if 'conn' in locals():
            conn.close()


def get_last_interaction(jid: str) -> str:
    """Get most recent message involving the contact."""
    who = Directory().spellings(jid)
    try:
        conn = sqlite3.connect(MESSAGES_DB_PATH)
        cursor = conn.cursor()
        
        cursor.execute("""
            SELECT 
                m.timestamp,
                m.sender,
                c.name,
                m.content,
                m.is_from_me,
                c.jid,
                m.id,
                m.media_type
            FROM messages m
            JOIN chats c ON m.chat_jid = c.jid
            WHERE m.sender IN ({q}) OR c.jid IN ({q})
            ORDER BY m.timestamp DESC
            LIMIT 1
        """.format(q=','.join('?' * len(who))), (*who, *who))
        
        msg_data = cursor.fetchone()
        
        if not msg_data:
            return None
            
        message = Message(
            timestamp=datetime.fromisoformat(msg_data[0]),
            sender=msg_data[1],
            chat_name=msg_data[2],
            content=msg_data[3],
            is_from_me=msg_data[4],
            chat_jid=msg_data[5],
            id=msg_data[6],
            media_type=msg_data[7]
        )
        
        return format_message(message)
        
    except sqlite3.Error as e:
        print(f"Database error: {e}", file=sys.stderr)
        return None
    finally:
        if 'conn' in locals():
            conn.close()


def get_chat(chat_jid: str, include_last_message: bool = True) -> Optional[Chat]:
    """Get chat metadata by JID."""
    try:
        conn = sqlite3.connect(MESSAGES_DB_PATH)
        cursor = conn.cursor()
        
        query = """
            SELECT 
                c.jid,
                c.name,
                c.last_message_time,
                m.content as last_message,
                m.sender as last_sender,
                m.is_from_me as last_is_from_me
            FROM chats c
        """
        
        if include_last_message:
            query += """
                LEFT JOIN messages m ON c.jid = m.chat_jid 
                AND c.last_message_time = m.timestamp
            """
            
        query += " WHERE c.jid = ?"
        
        cursor.execute(query, (chat_jid,))
        chat_data = cursor.fetchone()
        
        if not chat_data:
            return None
            
        return _chat(chat_data, Directory())
        
    except sqlite3.Error as e:
        print(f"Database error: {e}", file=sys.stderr)
        return None
    finally:
        if 'conn' in locals():
            conn.close()


def get_direct_chat_by_contact(sender_phone_number: str) -> Optional[Chat]:
    """Get chat metadata by phone number (Maeve: or name; the person's LID chat counts as their direct chat)."""
    d = Directory()
    num = _digits(sender_phone_number)
    try:
        conn = sqlite3.connect(MESSAGES_DB_PATH)
        try:
            cur = conn.cursor()
            jid = _existing_chat(cur, d.spellings(num)) if len(num) >= 5 else None
            if not jid and len(num) >= 5:
                row = cur.execute("SELECT jid FROM chats WHERE jid LIKE ? AND jid NOT LIKE '%@g.us' LIMIT 1", (f"%{num}%",)).fetchone()
                jid = row[0] if row else None
            if not jid and not num:
                hits = search_contacts(sender_phone_number)
                jid = _existing_chat(cur, d.spellings(hits[0].jid)) if hits else None
            if not jid:
                return None
            row = cur.execute("""
                SELECT c.jid, c.name, c.last_message_time, m.content, m.sender, m.is_from_me
                FROM chats c LEFT JOIN messages m ON c.jid = m.chat_jid AND c.last_message_time = m.timestamp
                WHERE c.jid = ? LIMIT 1
            """, (jid,)).fetchone()
            return _chat(row, d) if row else None
        finally:
            conn.close()
    except sqlite3.Error as e:
        print(f"Database error: {e}", file=sys.stderr)
        return None

def send_message(recipient: str, message: str) -> Tuple[bool, str]:
    try:
        # Validate input
        if not recipient:
            return False, "Recipient must be provided"
        
        recipient = resolve_recipient(recipient)  # Maeve: the JID the chat uses (LID or phone)
        url = f"{WHATSAPP_API_BASE_URL}/send"
        payload = {
            "recipient": recipient,
            "message": message,
        }
        
        response = requests.post(url, json=payload, headers=API_HEADERS)
        
        # Check if the request was successful
        if response.status_code == 200:
            result = response.json()
            return result.get("success", False), result.get("message", "Unknown response")
        else:
            return False, f"Error: HTTP {response.status_code} - {response.text}"
            
    except requests.RequestException as e:
        return False, f"Request error: {str(e)}"
    except json.JSONDecodeError:
        return False, f"Error parsing response: {response.text}"
    except Exception as e:
        return False, f"Unexpected error: {str(e)}"

def send_file(recipient: str, media_path: str) -> Tuple[bool, str]:
    try:
        # Validate input
        if not recipient:
            return False, "Recipient must be provided"
        
        if not media_path:
            return False, "Media path must be provided"
        
        if not os.path.isfile(media_path):
            return False, f"Media file not found: {media_path}"
        
        recipient = resolve_recipient(recipient)  # Maeve: the JID the chat uses (LID or phone)
        url = f"{WHATSAPP_API_BASE_URL}/send"
        payload = {
            "recipient": recipient,
            "media_path": media_path
        }
        
        response = requests.post(url, json=payload, headers=API_HEADERS)
        
        # Check if the request was successful
        if response.status_code == 200:
            result = response.json()
            return result.get("success", False), result.get("message", "Unknown response")
        else:
            return False, f"Error: HTTP {response.status_code} - {response.text}"
            
    except requests.RequestException as e:
        return False, f"Request error: {str(e)}"
    except json.JSONDecodeError:
        return False, f"Error parsing response: {response.text}"
    except Exception as e:
        return False, f"Unexpected error: {str(e)}"

def send_audio_message(recipient: str, media_path: str) -> Tuple[bool, str]:
    try:
        # Validate input
        if not recipient:
            return False, "Recipient must be provided"
        
        if not media_path:
            return False, "Media path must be provided"
        
        if not os.path.isfile(media_path):
            return False, f"Media file not found: {media_path}"

        if not media_path.endswith(".ogg"):
            try:
                media_path = audio.convert_to_opus_ogg_temp(media_path)
            except Exception as e:
                return False, f"Error converting file to opus ogg. You likely need to install ffmpeg: {str(e)}"
        
        recipient = resolve_recipient(recipient)  # Maeve: the JID the chat uses (LID or phone)
        url = f"{WHATSAPP_API_BASE_URL}/send"
        payload = {
            "recipient": recipient,
            "media_path": media_path
        }
        
        response = requests.post(url, json=payload, headers=API_HEADERS)
        
        # Check if the request was successful
        if response.status_code == 200:
            result = response.json()
            return result.get("success", False), result.get("message", "Unknown response")
        else:
            return False, f"Error: HTTP {response.status_code} - {response.text}"
            
    except requests.RequestException as e:
        return False, f"Request error: {str(e)}"
    except json.JSONDecodeError:
        return False, f"Error parsing response: {response.text}"
    except Exception as e:
        return False, f"Unexpected error: {str(e)}"

def download_media(message_id: str, chat_jid: str) -> Optional[str]:
    """Download media from a message and return the local file path.
    
    Args:
        message_id: The ID of the message containing the media
        chat_jid: The JID of the chat containing the message
    
    Returns:
        The local file path if download was successful, None otherwise
    """
    try:
        url = f"{WHATSAPP_API_BASE_URL}/download"
        payload = {
            "message_id": message_id,
            "chat_jid": chat_jid
        }
        
        response = requests.post(url, json=payload, headers=API_HEADERS)
        
        if response.status_code == 200:
            result = response.json()
            if result.get("success", False):
                path = result.get("path")
                print(f"Media downloaded successfully: {path}", file=sys.stderr)
                return path
            else:
                print(f"Download failed: {result.get('message', 'Unknown error')}", file=sys.stderr)
                return None
        else:
            print(f"Error: HTTP {response.status_code} - {response.text}", file=sys.stderr)
            return None
            
    except requests.RequestException as e:
        print(f"Request error: {str(e)}", file=sys.stderr)
        return None
    except json.JSONDecodeError:
        print(f"Error parsing response: {response.text}", file=sys.stderr)
        return None
    except Exception as e:
        print(f"Unexpected error: {str(e)}", file=sys.stderr)
        return None



# ───────────── Maeve (PATCHES.md): stickers and images the model can SEE ─────────────
_FRAMES_SWIFT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'webp_frames.swift')
_IMAGE_EXT = ('webp', 'jpg', 'jpeg', 'png', 'gif', 'heic')
_TRANSCRIBE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'transcribe.sh')
_AUDIO_EXT = ('ogg', 'oga', 'opus', 'm4a', 'mp3', 'aac', 'wav', 'amr')


def transcript(path: str) -> Optional[str]:
    """What a voice note / audio file says (transcribe.sh: ffmpeg + whisper.cpp on this Mac). None for other media or when it fails."""
    if not path or path.rsplit('.', 1)[-1].lower() not in _AUDIO_EXT or not os.path.isfile(path):
        return None
    try:
        out = subprocess.run(['/bin/sh', _TRANSCRIBE, path], capture_output=True, text=True, timeout=300)
        return out.stdout.strip() if out.returncode == 0 else None
    except (subprocess.SubprocessError, OSError) as e:
        print(f"Transcription failed: {e}", file=sys.stderr)
        return None


def is_animated_webp(path: str) -> bool:
    with open(path, 'rb') as f:
        head = f.read(64)
    return head[:4] == b'RIFF' and head[8:12] == b'WEBP' and b'ANIM' in head


def media_previews(path: str) -> List[str]:
    """PNG renderings (≤ 1024 px) of a downloaded image or sticker, next to the file: one for a still image, the first and a
    middle frame for an animated webp (ImageIO through /usr/bin/swift — sips only decodes the first frame). [] for other media."""
    if not path or path.rsplit('.', 1)[-1].lower() not in _IMAGE_EXT or not os.path.isfile(path):
        return []
    base = path.rsplit('.', 1)[0]
    try:
        if path.lower().endswith('.webp') and is_animated_webp(path):
            out = subprocess.run(['/usr/bin/swift', _FRAMES_SWIFT, path, base], capture_output=True, text=True, timeout=60)
            frames = [l for l in out.stdout.splitlines() if l.endswith('.png') and os.path.isfile(l)]
            for f in frames:
                subprocess.run(['/usr/bin/sips', '-Z', '1024', f], capture_output=True, timeout=30)
            return frames
        png = f"{base}.preview.png"
        subprocess.run(['/usr/bin/sips', '-s', 'format', 'png', '-Z', '1024', path, '--out', png], capture_output=True, timeout=30, check=True)
        return [png] if os.path.isfile(png) else []
    except (subprocess.SubprocessError, OSError) as e:
        print(f"Preview failed: {e}", file=sys.stderr)
        return []
