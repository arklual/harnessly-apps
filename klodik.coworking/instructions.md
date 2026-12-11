# Коворкинг

The person can watch every agent of this machine in the view `app:klodik.coworking`. It reads `.coworking/agents.json` in
the workspace, which `feeder.py` from the app's folder writes every two seconds. If the person says the view is empty or
stale, the feeder is not running: tell them to start it (`python3 ~/apps/klodik.coworking/feeder.py --dir <workspace>`).
Do not write that file yourself.
