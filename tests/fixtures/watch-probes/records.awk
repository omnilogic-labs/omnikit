END { print NR >> (ENVIRON["WATCH_JOB"] "/usage.rows") }
