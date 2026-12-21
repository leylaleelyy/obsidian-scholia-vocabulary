declare module "@codemirror/language" {
  import { EditorState } from "@codemirror/state";

  export interface SyntaxNodeRef {
    readonly name: string;
    readonly from: number;
    readonly to: number;
  }

  export interface SyntaxTree {
    iterate(config: {
      from?: number;
      to?: number;
      enter(node: SyntaxNodeRef): boolean | void;
      leave?(node: SyntaxNodeRef): void;
    }): void;
  }

  export function syntaxTree(state: EditorState): SyntaxTree;
}
