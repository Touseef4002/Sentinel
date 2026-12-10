"""Grant one registered local account read access. Requires local Compose operator access."""
import argparse
import subprocess

parser = argparse.ArgumentParser()
parser.add_argument("email")
parser.add_argument("project")
args = parser.parse_args()
if not args.project.strip() or len(args.project)>256:
    parser.error("provide a project name of 1–256 characters")
sql = """INSERT INTO project_members(user_id,project)
SELECT id, :'project' FROM web_users WHERE email=:'email'
ON CONFLICT DO NOTHING;
SELECT count(*) FROM project_members m JOIN web_users u ON u.id=m.user_id
WHERE u.email=:'email' AND m.project=:'project';
"""
reply = subprocess.check_output(["docker","compose","exec","-T","postgres","psql","-XAtq",
    "-U","sentinel","-d","sentinel","-v","ON_ERROR_STOP=1","-v","email="+args.email.strip().lower(),
    "-v","project="+args.project],input=sql,text=True)
if reply.strip()!="1":
    raise SystemExit("Account was not found. Register it before granting access.")
print("Project access granted.")
