#!/bin/sh
# Regenerates src/icons.rs from the lucide package the web client uses. Run from apps/desktop.
set -e
LUCIDE=$(cd ../web && node -p 'require("path").dirname(require.resolve("lucide/package.json"))')
AGENT="bot,briefcase,search,microscope,pen-line,newspaper,code,wrench,chart-line,wallet,scale,calendar,mail,megaphone,users,book-open,graduation-cap,languages,brain,lightbulb,sparkles,palette,camera,music,globe,plane,house,shopping-cart,utensils,heart-pulse,dumbbell,shield"
EXTRA="plus,chevrons-up-down,clipboard-list,cable,settings,user,log-out"
AGENT_ICONS=$AGENT node scripts/icons.mjs "$LUCIDE" $(echo "$AGENT,$EXTRA" | tr , ' ') > src/icons.rs.tmp
mv src/icons.rs.tmp src/icons.rs
