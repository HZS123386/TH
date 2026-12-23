"""Sunlands product for the dedicated Pay59 checkout. Amount is in satang."""
from dataclasses import replace

PRODUCT_NO = "1932612160009"
ITEM_NO = "193261216000901"
TITLE = "FATE·TAROT"
AMOUNT_MINOR = 5900


def with_product(settings):
    # The shared FATE environment can still point to a different product.
    return replace(settings, sunlands_product_no=PRODUCT_NO, sunlands_item_no=ITEM_NO,
                   sunlands_item_title=TITLE)
