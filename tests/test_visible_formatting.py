import json
import re
from pathlib import Path
import pytest
import app as app_module

CASES = json.loads((Path(__file__).parent / 'fixtures/formatted-visible-text.json').read_text(encoding='utf-8'))


@pytest.mark.parametrize('wire,visible', CASES)
def test_excerpt_validation_uses_the_same_visible_text_as_the_editor(wire, visible):
    assert app_module.visible_message_text(wire) == visible
    quote = re.sub(r'(?:https?://|mailto:)[^\s<>]+|:hots_[a-z]+_[a-z]+:|[\\\[\]*_~|`>]',
                   lambda item: '\\' + item[0] if len(item[0]) == 1 else item[0], visible)
    assert app_module.reply_quote_matches(wire, quote)
    assert not app_module.reply_quote_matches(wire, 'поддельный фрагмент')


def test_empty_formatted_spans_cannot_validate_a_forged_excerpt():
    assert not app_module.reply_quote_matches('настоящее сообщение', '```\n\n```')
