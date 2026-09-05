import json
from pathlib import Path

import pytest

from app import message_links


FIXTURES = json.loads((Path(__file__).parent / 'fixtures' / 'message-links.json').read_text(encoding='utf-8'))


@pytest.mark.parametrize('fixture', FIXTURES, ids=lambda fixture: fixture['body'])
def test_message_link_parity(fixture):
    assert message_links(fixture['body']) == fixture['links']
