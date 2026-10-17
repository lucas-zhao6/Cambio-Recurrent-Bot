"""Public visual positions, independent of compact engine/bot hand indices."""
from copy import deepcopy
import re


class HandSlots:
    def __init__(self, game):
        self.game = game
        self.slots = [list(range(len(hand))) for hand in game.hands]
        self.capacity = [max(4, len(hand)) for hand in game.hands]
        self.events = list(game.events)
        self.snap = deepcopy(game.last_snap)

    def position(self, owner, index):
        return self.slots[owner][index]

    def action_args(self, kind, args, actor, *, incoming=False):
        args = list(args)
        def pos(owner, value):
            if type(owner) is not int or not 0 <= owner < len(self.slots): raise ValueError('Invalid owner')
            if incoming:
                try: return self.slots[owner].index(value)
                except ValueError: raise ValueError('That spot is empty') from None
            return self.position(owner, value)
        if kind == 'replace' and len(args) == 1: args[0] = pos(actor, args[0])
        elif kind == 'peek' and len(args) == 2: args[1] = pos(args[0], args[1])
        elif kind == 'swap' and len(args) == 4:
            pairs = [(args[0], pos(args[0], args[1])), (args[2], pos(args[2], args[3]))]
            args = [value for pair in sorted(pairs) for value in pair]
        elif kind == 'king_peek' and len(args) == 3:
            args[0], args[2] = pos(actor, args[0]), pos(args[1], args[2])
        elif kind == 'snap': args = sorted(pos(actor, value) for value in args)
        return args

    def advance(self, action, actor, event_start):
        before = deepcopy(self.slots)
        if action.kind == 'snap' and action.args:
            snap = deepcopy(self.game.last_snap)
            removed = {a['position'] for a in snap['attempts'] if a['correct']}
            self.slots[actor] = [slot for index, slot in enumerate(before[actor]) if index not in removed]
            # Lowest empty spot first, including spots vacated in this batch.
            for _ in snap['penalty_positions']:
                slot = next(i for i in range(self.capacity[actor] + 1) if i not in self.slots[actor])
                self.slots[actor].append(slot)
                self.capacity[actor] = max(self.capacity[actor], slot + 1)
            for key in ('selected','correct','wrong'):
                snap[key] = [before[actor][i] for i in snap[key]]
            for attempt in snap['attempts']:
                attempt['position'] = before[actor][attempt['position']]
                if attempt['return_position'] is not None:
                    attempt['return_position'] = self.position(actor, attempt['return_position'])
                if attempt['penalty_position'] is not None:
                    attempt['penalty_position'] = self.position(actor, attempt['penalty_position'])
            snap['penalty_positions'] = [self.position(actor, i) for i in snap['penalty_positions']]
            self.snap = snap
        for turn, public, owner, private in self.game.events[event_start:]:
            self.events.append((turn, self._line(public, before), owner, self._line(private, before) if private else private))
        assert all(len(slots) == len(hand) and len(set(slots)) == len(slots)
                   for slots, hand in zip(self.slots, self.game.hands))

    def _line(self, line, before):
        # Translate at event creation: later compaction must never rewrite history.
        names=sorted(enumerate(self.game.names),key=lambda pair:len(pair[1]),reverse=True)
        owners={name:owner for owner,name in names}
        pattern='('+'|'.join(re.escape(name) for _,name in names)+r') \(position (\d+)\)'
        line=re.sub(pattern,lambda m:f'{m[1]} (position {before[owners[m[1]]][int(m[2])]})',line)
        for owner,name in names:
            if not line.startswith(name+' '): continue
            body=line[len(name)+1:]
            if not body.startswith(('replaced position ','put ','snapped ','missed a snap at position ','received a face-down penalty card at position ')): continue
            slots=self.slots if body.startswith('received a face-down penalty card') else before
            body=re.sub(r'(?<!\()\bposition (\d+)',lambda m:f'position {slots[owner][int(m[1])]}',body)
            line=name+' '+body.replace('higher positions shift down by one.','the spot stays empty.')
            break
        return line

    def history(self, viewer, visible):
        return [f'Turn {turn} · {private if visible and owner == viewer and private else public}'
                for turn, public, owner, private in self.events
                if not public.endswith(' passed the snap opportunity.')]
