import CoreGraphics
import Foundation

let args = CommandLine.arguments
guard args.count >= 3, let x = Double(args[1]), let y = Double(args[2]) else {
    fputs("usage: hid-click x y\n", stderr)
    exit(1)
}

let point = CGPoint(x: x, y: y)
let src = CGEventSource(stateID: .hidSystemState)
let move = CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left)
let down = CGEvent(mouseEventSource: src, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left)
let up = CGEvent(mouseEventSource: src, mouseType: .leftMouseUp, mouseCursorPosition: point, mouseButton: .left)
move?.post(tap: .cghidEventTap)
usleep(40000)
down?.post(tap: .cghidEventTap)
usleep(80000)
up?.post(tap: .cghidEventTap)
