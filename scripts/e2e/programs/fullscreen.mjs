// A full screen program that stays: takes the alternate screen and waits to be stopped.
process.stdout.write("\x1b[?1049h\x1b[2J\x1b[HFULL-SCREEN-PROGRAM");
setInterval(() => {}, 1000);
