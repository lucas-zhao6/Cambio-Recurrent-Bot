"""Versioned weights for the v1.5 timing teacher."""

from functools import lru_cache
import hashlib
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parent
DIGESTS = {
    "improved": "049aca7072787d1e1082c6ad2aae578aa6fae6c70c4eb88b703475498e8b8b3a",
    "many": "e898e9385665a4abe23b6c4c29ad03c5ff8521960dea356fed3ce83eebcccc68",
    "extended": "da9a5ae1ed1918bfd04ca0de3942584c214a41c7280982f463446426745f1efe",
    "timing": "dce8820e89b983d7d992b9c314d0181a3e949c15961b2e269861691f0207f982",
}


@lru_cache(maxsize=None)
def load(name):
    path = ROOT / (name + ".npz")
    if hashlib.sha256(path.read_bytes()).hexdigest() != DIGESTS[name]:
        raise ValueError(f"Unrecognized teacher weights for {name}")
    with np.load(path, allow_pickle=False) as arrays:
        values = {k: np.require(arrays[k], requirements=["C"]) for k in arrays.files}
    for array in values.values():
        if not np.isfinite(array).all():
            raise ValueError(f"Non-finite teacher weights for {name}")
        array.setflags(write=False)
    return values
