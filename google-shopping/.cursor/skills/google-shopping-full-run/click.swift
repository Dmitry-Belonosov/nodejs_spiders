import Foundation
import CoreGraphics
let args = CommandLine.arguments
let x = CGFloat(Double(args[1])!)
let y = CGFloat(Double(args[2])!)
let pt = CGPoint(x: x, y: y)
CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: .left)!.post(tap: .cghidEventTap)
usleep(80000)
CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: pt, mouseButton: .left)!.post(tap: .cghidEventTap)
usleep(40000)
CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: pt, mouseButton: .left)!.post(tap: .cghidEventTap)
print("clicked", x, y, "now", CGEvent(source:nil)!.location)
