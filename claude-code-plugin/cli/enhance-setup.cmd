@echo off
rem Prompt enhancer setup from cmd or PowerShell. See setup.mjs.
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON "%~dp0setup.mjs" %*
