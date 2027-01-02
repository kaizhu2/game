@echo off
chcp 65001 >nul
cd /d "%~dp0.."

echo ============================================================
echo  WorkBuddy Game — BBG 5Y Daily OHLCV Shards (xbbg 1.9.0)
echo ============================================================
if "%1"=="--incremental" (
  echo [Mode] Fast Incremental Append + Split/Div Drift Auto-Refresh
  python scripts\fetch_bbg_5y_daily_shards.py --incremental
) else (
  echo [Mode] Full 5Y Pull with Checkpoint Resume
  python scripts\fetch_bbg_5y_daily_shards.py
)
if errorlevel 1 (
  echo [ERROR] Script exited with error. Re-run to resume from checkpoint.
  pause
  exit /b 1
)
echo [DONE] Shards updated in data\daily_5y_shards\
echo        Push to GitHub: git add data/daily_5y_shards ^&^& git commit -m "data(radar): update BBG 5Y daily OHLCV shards" ^&^& git push origin HEAD:main
pause
