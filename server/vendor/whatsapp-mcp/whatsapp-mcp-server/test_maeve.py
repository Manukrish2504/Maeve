"""Maeve patch tests (PATCHES.md): LID ↔ phone names, search, recipient choice, sticker/image previews. Synthetic stores only;
requests.post is mocked — nothing is ever sent. Run: uv run python -m unittest test_maeve -v"""
import base64, os, sqlite3, struct, tempfile, unittest
from pathlib import Path
from unittest import mock

TMP = tempfile.mkdtemp()
os.environ['MESSAGES_DB_PATH'] = os.path.join(TMP, 'messages.db')
os.environ.pop('WHATSAPP_API_BASE_URL', None)
import whatsapp  # noqa: E402

LID, PN = '111222333444555', '61400000001'          # Leela: only a LID chat
LID2, PN2 = '999888777666555', '61400000002'        # Bob: a phone chat stored under its digits, contact under the LID
STATIC_WEBP = base64.b64decode('UklGRqgBAABXRUJQVlA4WAoAAAAQAAAADwAADwAAQUxQSMMAAAABJ6KokSTleucYX+ffKpmImP90cY3gJjDi4Yt3MsjBEVyDKzDosHgVjnhRNcEIDAJPkqBqsFUZHNa2bUYvTsZ2PLbtd/uvKa4hov9J0f2PkPe6REkkGzolkTTzFG0Ox9PlFiD0CxS+kOGDtxoynjaCfx0pfk52CPuInrOR75lzRugygtv4zEiy90UwfSD9NheMITJWLaXWayO8XeOlWRXVnIGk2W6WdYoYMQ+KqixQNPowgt+6a1BSKbUtz+lUFAoBAAAAVlA4IL4AAACQAgCdASoQABAAAwA0JbACdDBPCIUMfAMdCCz96AD+/XSg/QKbH4r3Q3ycN/bSDK/T/zVo4u6nvclvG/SqxWOuup+XhN9BojvaW+Tv+MvxvX/hr/o/5Qns9LtmX/+qKdl/yWznhuasl7nkxvSTI4xf3Y85VSB/lU/8Ofj/b9JrA+ifvIOYZm2x1RP/dhfmsf5diuSfR7+z+r/+HR3zEo/+XM/B+vkYw73Pzx+ROaAB/ZoBSzEs3rzZe6qsAAAA')


def animated_webp(frame: bytes, frames: int = 2) -> bytes:
    """An animated WebP container (VP8X + ANIM + ANMF×n) around the chunks of a static VP8X WebP."""
    body, i = b'', 30  # skip RIFF header (12) + VP8X chunk (18)
    while i < len(frame):
        size = struct.unpack('<I', frame[i + 4:i + 8])[0]
        body += frame[i:i + 8 + size + (size & 1)]
        i += 8 + size + (size & 1)
    w = h = 16
    u24 = lambda v: struct.pack('<I', v)[:3]
    chunk = lambda tag, data: tag + struct.pack('<I', len(data)) + data + (b'\0' if len(data) & 1 else b'')
    anmf = chunk(b'ANMF', u24(0) + u24(0) + u24(w - 1) + u24(h - 1) + u24(100) + b'\0' + body)
    payload = b'WEBP' + chunk(b'VP8X', bytes([0x12, 0, 0, 0]) + u24(w - 1) + u24(h - 1)) + chunk(b'ANIM', b'\0\0\0\0' + b'\0\0') + anmf * frames
    return b'RIFF' + struct.pack('<I', len(payload)) + payload


def setUpModule():
    m = sqlite3.connect(os.path.join(TMP, 'messages.db'))
    m.executescript('''
        CREATE TABLE chats (jid TEXT PRIMARY KEY, name TEXT, last_message_time TIMESTAMP);
        CREATE TABLE messages (id TEXT, chat_jid TEXT, sender TEXT, content TEXT, timestamp TIMESTAMP, is_from_me BOOLEAN, media_type TEXT, filename TEXT,
          url TEXT, media_key BLOB, file_sha256 BLOB, file_enc_sha256 BLOB, file_length INTEGER, PRIMARY KEY (id, chat_jid));''')
    m.executemany('INSERT INTO chats VALUES (?,?,?)', [(f'{LID}@lid', LID, '2026-10-30 10:00:00'), (f'{PN2}@s.whatsapp.net', PN2, '2026-10-30 09:00:00'), ('42@g.us', 'Family', '2026-10-30 08:00:00')])
    m.executemany('INSERT INTO messages (id, chat_jid, sender, content, timestamp, is_from_me) VALUES (?,?,?,?,?,?)', [
        ('m1', f'{LID}@lid', LID, 'hey there', '2026-10-30 10:00:00', 0),
        ('m2', f'{PN2}@s.whatsapp.net', PN2, 'yo', '2026-10-30 09:00:00', 0),
        ('m3', '42@g.us', f'{LID}@lid', '[sticker: 😢]', '2026-10-30 08:00:00', 0)])
    m.commit(); m.close()
    w = sqlite3.connect(os.path.join(TMP, 'whatsapp.db'))
    w.executescript('''
        CREATE TABLE whatsmeow_lid_map (lid TEXT PRIMARY KEY, pn TEXT UNIQUE NOT NULL);
        CREATE TABLE whatsmeow_contacts (our_jid TEXT, their_jid TEXT, first_name TEXT, full_name TEXT, push_name TEXT, business_name TEXT, redacted_phone TEXT,
          PRIMARY KEY (our_jid, their_jid));''')
    w.executemany('INSERT INTO whatsmeow_lid_map VALUES (?,?)', [(LID, PN), (LID2, PN2)])
    w.executemany('INSERT INTO whatsmeow_contacts (our_jid, their_jid, first_name, full_name, push_name, business_name) VALUES ("me",?,?,?,?,?)', [
        (f'{PN}@s.whatsapp.net', 'Leela', 'Leela Panda', 'leela', ''),
        (f'{LID}@lid', '', '', 'leelauu', ''),
        (f'{LID2}@lid', '', '', 'Bob', ''),
        ('61400000003@s.whatsapp.net', '', '', '', 'Pizza Co')])
    w.commit(); w.close()


class LidResolution(unittest.TestCase):
    def test_directory(self):
        d = whatsapp.Directory()
        self.assertEqual(d.label(f'{LID}@lid', LID), f'Leela Panda (+{PN})')       # full name of the phone spelling wins over the LID's push name
        self.assertEqual(d.label(f'{PN2}@s.whatsapp.net', PN2), f'Bob (+{PN2})')  # digits-only chat name is not a name; push name via the LID
        self.assertEqual(d.label('42@g.us', 'Family'), 'Family')

    def test_search_by_name_and_phone(self):
        for q in ('leela panda', PN, '+61 400 000 001'):
            hits = whatsapp.search_contacts(q)
            self.assertEqual([(c.jid, c.phone_number) for c in hits], [(f'{LID}@lid', PN)], q)
        self.assertEqual([c.jid for c in whatsapp.search_contacts('bob')], [f'{PN2}@s.whatsapp.net'])
        self.assertEqual([c.jid for c in whatsapp.search_contacts('pizza')], ['61400000003@s.whatsapp.net'])

    def test_chats_and_messages(self):
        self.assertEqual([c.jid for c in whatsapp.list_chats(query='leela')], [f'{LID}@lid'])
        self.assertEqual(whatsapp.get_direct_chat_by_contact(PN).jid, f'{LID}@lid')
        self.assertEqual(whatsapp.get_direct_chat_by_contact('Leela Panda').jid, f'{LID}@lid')
        out = whatsapp.list_messages(sender_phone_number=PN, include_context=False)
        self.assertIn(f'From: Leela Panda (+{PN}): hey there', out)
        self.assertIn(f'Chat: Leela Panda (+{PN})', out)
        self.assertIn('[sticker: 😢]', whatsapp.list_messages(chat_jid='42@g.us', include_context=False))
        self.assertEqual({c.jid for c in whatsapp.get_contact_chats(f'{PN}@s.whatsapp.net')}, {f'{LID}@lid', '42@g.us'})

    def test_send_uses_the_chat_jid(self):
        ok = mock.Mock(status_code=200, json=lambda: {'success': True, 'message': 'sent'})
        with mock.patch.object(whatsapp.requests, 'post', return_value=ok) as post:
            for given, used in ((PN, f'{LID}@lid'), (f'{PN}@s.whatsapp.net', f'{LID}@lid'), (f'{LID}@lid', f'{LID}@lid'), (PN2, PN2), ('42@g.us', '42@g.us')):
                whatsapp.send_message(given, 'hi')
                self.assertEqual(post.call_args.kwargs['json']['recipient'], used, given)


class Previews(unittest.TestCase):
    def test_static_and_animated_webp(self):
        d = tempfile.mkdtemp()
        static, anim = os.path.join(d, 'a_sticker.webp'), os.path.join(d, 'b_sticker.webp')
        Path(static).write_bytes(STATIC_WEBP)
        Path(anim).write_bytes(animated_webp(STATIC_WEBP, 3))
        self.assertFalse(whatsapp.is_animated_webp(static))
        self.assertTrue(whatsapp.is_animated_webp(anim))
        for path, n in ((static, 1), (anim, 2)):
            pngs = whatsapp.media_previews(path)
            self.assertEqual(len(pngs), n, path)
            for p in pngs:
                self.assertEqual(Path(p).read_bytes()[:8], b'\x89PNG\r\n\x1a\n')
        self.assertEqual(whatsapp.media_previews(os.path.join(d, 'x.ogg')), [])

    def test_download_tool_returns_image_content(self):
        import main
        d = tempfile.mkdtemp()
        path = os.path.join(d, 'm9_sticker.webp')
        Path(path).write_bytes(STATIC_WEBP)
        with mock.patch.object(main, 'whatsapp_download_media', return_value=path):
            out = main.download_media('m9', f'{LID}@lid')
        self.assertIn('<external-content source="whatsapp-media">sticker from Leela Panda', out[0])
        self.assertEqual(out[1].to_image_content().mimeType, 'image/png')

    def test_download_tool_transcribes_voice_notes(self):
        import main
        path = os.path.join(tempfile.mkdtemp(), 'm7_audio_20261217_101010.ogg')
        Path(path).write_bytes(b'OggS')
        with mock.patch.object(main, 'whatsapp_download_media', return_value=path), \
                mock.patch.object(main, 'transcript', return_value='running late, start without me') as heard:
            out = main.download_media('m7', f'{LID}@lid')
        heard.assert_called_once_with(path)
        self.assertEqual(len(out), 1)
        self.assertIn('voice note from Leela Panda', out[0])
        self.assertIn('it says: running late, start without me</external-content>', out[0])
        self.assertIsNone(whatsapp.transcript(os.path.join(tempfile.mkdtemp(), 'x.jpg')))  # not audio: never runs whisper


if __name__ == '__main__':
    unittest.main()
