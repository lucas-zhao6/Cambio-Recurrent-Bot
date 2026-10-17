"""Bounded room chat; deliberately independent of game state and bot observations."""
from collections import OrderedDict, deque
from datetime import datetime, timezone
import re
import time

CHAT_HISTORY_LIMIT = 100
CHAT_TEXT_LIMIT = 500
CHAT_BURST_LIMIT = 5
CHAT_WINDOW_SECONDS = 10


class RoomChat:
    """Called only while the owning room's lock is held. Never logs message text."""
    def __init__(self):
        self.messages = deque(maxlen=CHAT_HISTORY_LIMIT)
        self.sequence = 0
        self.rates = OrderedDict()
        self.receipts = OrderedDict()

    def send(self, seat, name, text, client_id):
        if not isinstance(client_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{8,64}', client_id):
            raise ValueError('Please retry this message with a valid message ID.')
        if not isinstance(text, str) or len(text) > CHAT_TEXT_LIMIT:
            raise ValueError('Messages can contain up to 500 characters.')
        text = text.replace('\r\n', '\n').replace('\r', '\n').strip()
        if not text: raise ValueError('Write a message first.')
        if any((ord(c) < 32 and c not in '\n\t') or ord(c) == 127 for c in text):
            raise ValueError('That message contains unsupported control characters.')
        key = (seat, client_id)
        previous = self.receipts.get(key)
        if previous:
            if previous['text'] != text: raise ValueError('That message ID was already used. Please send a new message.')
            return previous, True
        now = time.monotonic()
        queue = self.rates.setdefault(seat, deque())
        self.rates.move_to_end(seat)
        while queue and queue[0] <= now - CHAT_WINDOW_SECONDS: queue.popleft()
        if len(queue) >= CHAT_BURST_LIMIT:
            raise ValueError('Chat is moving quickly. Wait a few seconds before sending again.')
        queue.append(now)
        while len(self.rates) > 64: self.rates.popitem(last=False)
        self.sequence += 1
        message = {'id': self.sequence, 'sender_id': seat, 'sender_name': name,
                   'text': text, 'sent_at': datetime.now(timezone.utc).isoformat(timespec='milliseconds')}
        self.messages.append(message)
        self.receipts[key] = message
        while len(self.receipts) > 200: self.receipts.popitem(last=False)
        return message, False

    def announce_visibility(self, enabled):
        """Server-owned bounded system message; client chat cannot spoof it."""
        self.sequence += 1
        message={'id':self.sequence, 'sender_id':None, 'sender_name':'Table',
                 'system':True, 'text':f"Host turned card visibility {'on' if enabled else 'off'} for the next game.",
                 'sent_at':datetime.now(timezone.utc).isoformat(timespec='milliseconds')}
        self.messages.append(message)
        return message

    def history(self):
        return {'messages': list(self.messages), 'limit': CHAT_HISTORY_LIMIT,
                'max_length': CHAT_TEXT_LIMIT}
