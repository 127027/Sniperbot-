"""Verify three Bitquery demo Parquet files and report aggregate counts only."""

import argparse
from datetime import timezone
import hashlib
import json
from pathlib import Path

import numpy as np
import pyarrow.parquet as pq


BUCKET = "https://bitquery-blockchain-dataset.s3.us-east-1.amazonaws.com/"
DAILY_CATALOG = "https://bitquery.io/datastore/datasets/all-tokens-ohlcv"
SOLANA_CATALOG = "https://www.bitquery.io/datastore/datasets/solana-dex-all"
EXPECTED_SHA256 = {
    "bitquery-all-token-ohlcv-2026-10-08_sample.parquet":
        "ad9035bb6957a86b6d0651611c86066020bed77ffe2e3e992d95596c7f02978d",
    "bitquery-solana-dex-trades-2026-06-01_sample.parquet":
        "585773ec29cde54961ebb3699dae638761d7246fc1421b07ea46f7c6464a96ac",
    "bitquery-solana-dex-pools-2026-06-01_sample.parquet":
        "520d0238f1b6b4aba8300a235663f09512571e4f50156b991c32751871988929",
}
PROGRAMS = {
    "PumpSwap": "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA",
    "Pump.fun bonding curve": "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P",
    "Raydium CPMM": "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C",
}


def read_sample(input_dir, name, source_path, catalog, expected_shape, date_utc):
    path = input_dir / name
    with path.open("rb") as file:
        sha256 = hashlib.file_digest(file, "sha256").hexdigest()
    if sha256 != EXPECTED_SHA256[name]:
        raise ValueError(f"{name} does not match the previously verified SHA-256")

    parquet = pq.ParquetFile(path)
    data = parquet.read().to_pandas()
    if data.shape != expected_shape or {str(day) for day in data["Block_Date"]} != {date_utc}:
        raise ValueError(f"{name} does not match the verified shape and UTC date")
    return {
        "local_filename": name,
        "source_url": BUCKET + source_path,
        "catalog_url": catalog,
        "bytes": path.stat().st_size,
        "sha256": sha256,
        "rows": parquet.metadata.num_rows,
        "columns": parquet.metadata.num_columns,
        "schema_arrow": {field.name: str(field.type) for field in parquet.schema_arrow},
        "date_utc": date_utc,
    }, data


def positive_finite_pair(first, second):
    return np.isfinite(first) & np.isfinite(second) & (first > 0) & (second > 0)


def daily_counts(data):
    addressed = data["Token_Address"].notna() & data["Token_Address"].ne("")
    identity = ["Token_Network", "Token_Address"]
    key = ["Block_Date", *identity]
    opening, closing = data["Price_Ohlc_Open"], data["Price_Ohlc_Close"]
    high, low = data["Price_Ohlc_High"], data["Price_Ohlc_Low"]
    open_close = positive_finite_pair(opening, closing)
    high_low = positive_finite_pair(high, low)
    return {
        "rows": len(data),
        "distinct_chain_address_including_native_empty_address": len(data[identity].drop_duplicates()),
        "distinct_chain_nonblank_address": len(data.loc[addressed, identity].drop_duplicates()),
        "blank_or_null_address_rows": int((~addressed).sum()),
        "extra_duplicate_day_chain_address_rows": int(data.duplicated(key).sum()),
        "rows_in_duplicate_day_chain_address_groups": int(data.duplicated(key, keep=False).sum()),
        "exact_duplicate_rows_beyond_first": int(data.duplicated().sum()),
        "positive_finite_usd_open_and_close": int(open_close.sum()),
        "close_gte_twice_open": int((open_close & (closing >= opening * 2)).sum()),
        "positive_finite_usd_high_and_low": int(high_low.sum()),
        "unordered_high_gte_twice_low": int((high_low & (high >= low * 2)).sum()),
    }


def summarize_daily(input_dir):
    metadata, data = read_sample(
        input_dir,
        "bitquery-all-token-ohlcv-2026-10-08_sample.parquet",
        "multichain/ohlcv/all_token_ohlcv_1d/2026-10-08_sample.parquet",
        DAILY_CATALOG,
        (37598, 20),
        "2026-10-08",
    )
    return {
        **metadata,
        "granularity": "One Bitquery token and UTC day, indexed USD prices aggregated from hourly bars.",
        "selection_limit": "Only rows in the vendor sample. Full-day coverage and representativeness are not established.",
        "missing_evidence": [
            "Pool address, quote mint and venue of each price",
            "Intraday time, chronological price sequence, block, instruction and transaction lineage",
            "Provider observation and local receipt times",
            "Amount-specific buy and sell quotes, liquidity and fees at signal time",
        ],
        "identity_check": "Exact provider Token_Network and Token_Address as stored. Blank address is also reported separately for native rows.",
        "close_gte_twice_open_definition": "Finite positive open and close, with close at least twice open. Daily endpoints do not establish executable quotes.",
        "unordered_high_gte_twice_low_definition": "Finite positive high and low, with high at least twice low. Daily OHLC does not establish that the low occurred before the high.",
        "total_counts": daily_counts(data),
        "chains": {
            str(chain): daily_counts(rows)
            for chain, rows in data.groupby("Token_Network", sort=True, dropna=False)
        },
    }


def utc_text(instant):
    return instant.to_pydatetime().replace(tzinfo=timezone.utc).isoformat()


def summarize_events(input_dir, kind, prefix, event_index, expected_shape, granularity):
    metadata, data = read_sample(
        input_dir,
        f"bitquery-solana-dex-{kind}-2026-06-01_sample.parquet",
        f"datashare/solana/all_dex/dex_{kind}/423000000_424000000.parquet",
        SOLANA_CATALOG,
        expected_shape,
        "2026-06-01",
    )
    program = f"{prefix}_Dex_ProgramAddress"
    market = f"{prefix}_Market_MarketAddress"
    has_market = data[market].notna() & data[market].ne("")
    counts = data[program].value_counts()
    return {
        **metadata,
        "granularity": granularity,
        "first_block_time_utc": utc_text(data["Block_Time"].min()),
        "last_block_time_utc": utc_text(data["Block_Time"].max()),
        "first_slot": int(data["Block_Slot"].min()),
        "last_slot": int(data["Block_Slot"].max()),
        "distinct_dex_programs": len(counts),
        "observed_maximum_rows_per_dex_program": int(counts.max()),
        "with_nonblank_market_address": int(has_market.sum()),
        "distinct_nonblank_markets_with_program": len(data.loc[has_market, [program, market]].drop_duplicates()),
        "distinct_signatures": int(data["Transaction_Signature"].nunique()),
        "extra_duplicate_program_signature_instruction_event_rows": int(
            data.duplicated([program, "Transaction_Signature", "Instruction_Index", event_index]).sum()
        ),
        "exact_dex_program_scopes": {
            name: {
                "program_address": address,
                "rows": int((data[program] == address).sum()),
                "rows_with_nonblank_market_address": int(((data[program] == address) & has_market).sum()),
            }
            for name, address in PROGRAMS.items()
        },
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input_dir", type=Path, help="directory with the three named, original sample files")
    parser.add_argument("--out", type=Path, help="aggregate JSON output path (default: input directory)")
    args = parser.parse_args()
    output = args.out or args.input_dir / "bitquery-sample-summary.json"
    summary = {
        "schema_version": "a02.bitquery-sample-summary.v1",
        "scope": "Aggregate observations from three anonymously downloaded official Bitquery samples. No annual or market-wide incidence estimate.",
        "retail_price_usd_for_rolling_30_day_daily_product_on_catalog": 400,
        "bitquery_claimed_utc_30_day_row_count_through_2026_10_08": 5498018,
        "bitquery_claimed_approximate_distinct_tokens_over_30_days": 3000000,
        "vendor_data_license_url": "https://bitquery.io/datastore/legal/data-license",
        "license_observation": "The samples were offered without account or payment. The Data Store checkout license is proprietary, and no separate open sample redistribution grant was found.",
        "download_cost_usd": 0,
        "daily_token_ohlcv_sample": summarize_daily(args.input_dir),
        "solana_dex_trade_sample": summarize_events(
            args.input_dir, "trades", "Trade", "Trade_Index", (622, 82),
            "Indexed swap event with UTC block time, slot, instruction, trade index and transaction signature.",
        ),
        "solana_dex_pool_event_sample": summarize_events(
            args.input_dir, "pools", "Pool", "PoolEvent_Index", (503, 64),
            "Indexed pool-state event with UTC block time, slot, instruction, pool event index and transaction signature.",
        ),
        "june_selection_limit": "At most 20 rows per DEX program from one day. The samples do not establish full-day activity, coverage of zero-trade launches, local data receipt times or execution quotes.",
        "exact_program_reference_urls": {
            "PumpSwap": "https://github.com/pump-fun/pump-public-docs/blob/main/docs/PUMP_SWAP_README.md",
            "Pump.fun bonding curve": "https://github.com/pump-fun/pump-public-docs/blob/main/docs/PUMP_PROGRAM_README.md",
            "Raydium CPMM": "https://docs.raydium.io/reference/program-addresses",
        },
    }
    output.write_text(json.dumps(summary, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(output)


if __name__ == "__main__":
    main()
