"""Product categories.

The source data has no category field, so one is derived from the product
description with ordered keyword rules. The first matching rule wins. The rules
are deliberately plain: they are easy to audit and give the same answer every
time, which matters because category is also a model feature.
"""

from __future__ import annotations

import re

RULES: list[tuple[str, str]] = [
    ("Christmas", r"CHRISTMAS|XMAS|ADVENT|SANTA|REINDEER|SNOWFLAKE|NOEL|BAUBLE"),
    ("Bags", r"\bBAGS?\b|SHOPPER|HOLDALL|SUITCASE|\bPURSE\b"),
    ("Candles & Lighting", r"CANDLE|T-?LIGHT|LANTERN|\bLAMP|LIGHTS?\b|INCENSE"),
    ("Kitchen & Dining", r"\bMUG|\bCUP|PLATE|BOWL|TEA ?POT|TEA TOWEL|TEA SET|TEA COFFEE|SPOON|CUTLERY|APRON|BAKING|CAKE|JELLY|KITCHEN|LUNCH|BOTTLE|GLASS\b|TRAY|COASTER|NAPKIN|SNACK|POPCORN|RECIPE|EGG|OVEN|JUG|PANTRY|COOK|TRIVET|DOILY|DOILIES|MOULD|FLASK|PETIT FOUR"),
    ("Storage & Tins", r"STORAGE|BASKET|\bBOX(ES)?\b|\bTINS?\b|DRAWER|HOOK|HANGER|\bRACK\b|\bJARS?\b|\bCHEST\b"),
    ("Party & Gift Wrap", r"PARTY|BUNTING|BALLOON|GIFT|WRAP|RIBBON|TISSUE|GARLAND|CONFETTI|PAPER CHAIN|STRAWS"),
    ("Stationery & Craft", r"\bCARDS?\b|NOTEBOOK|\bPENS?\b|PENCIL|ERASER|STICKER|STAMP|JOURNAL|STATIONERY|CRAFT|SEWING|KNITTING|CHALK|MEMO|CALENDAR|PASSPORT|TAPE\b|PATCHES"),
    ("Toys & Kids", r"TOY|CHILD|KIDS|GAME|PUZZLE|DOLL|SOLDIER|SKITTLES|JIGSAW|PLAYHOUSE|SPACEBOY|DINOSAUR|BINGO|DOMINOES|SKIPPING|BABY|WINDMILL"),
    ("Clocks & Signs", r"CLOCK|\bSIGN\b|THERMOMETER|PLAQUE|DOOR ?MAT|DOORSTOP|DOOR ?BELL"),
    ("Garden & Outdoor", r"GARDEN|PLANT|FLOWER|WATERING|BIRD|PICNIC|PARASOL|UMBRELLA|HERB|SEEDS|TREE"),
    ("Home Decor", r"FRAME|HEART|CUSHION|MIRROR|ORNAMENT|DECORATION|VASE|HANGING|WICKER|WREATH|WALL|DRESSER|CABINET|CHAIR|TABLE|QUILT|BLANKET|HOT WATER|WARMER|KNOB|BUILDING BLOCK"),
]

CATEGORIES = [name for name, _ in RULES] + ["General Merchandise"]
_COMPILED = [(name, re.compile(pattern)) for name, pattern in RULES]


def categorise(description: str) -> str:
    text = (description or "").upper()
    for name, pattern in _COMPILED:
        if pattern.search(text):
            return name
    return "General Merchandise"
