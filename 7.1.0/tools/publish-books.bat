@echo off
chcp 65001 >nul
echo ========================================================
echo   Manna 属灵书库 一键增量更新与云端发布脚本
echo   （后续新增电子书放进 D:\6.1.72 后双击本脚本即可，
echo     只增量上传新书，无需更新 App 安装包！）
echo ========================================================
echo.
echo [1/2] 正在扫描 D:\6.1.72 生成最新书包与书目索引...
python "D:\6.5.7\tools\build-books-library.py"
if errorlevel 1 (
  echo [错误] 书库构建失败，请检查 Python 环境或 D:\6.1.72 目录！
  pause
  exit /b 1
)
echo.
echo [2/2] 正在增量上传新书与目录至 Netlify 云端书库...
call npx --yes netlify-cli deploy --prod --dir="D:\6.5.7\dist-web\data\books" --site=562475fb-4208-47eb-be1a-28c65342790a --message="Incremental books library update"
if errorlevel 1 (
  echo [提示] 上传未完成，如登录过期可先运行一次 npx netlify-cli login
  pause
  exit /b 1
)
echo.
echo ========================================================
echo   发布完成！所有人打开手机 App 即可自动同步出新书！
echo ========================================================
pause
