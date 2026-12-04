from .app import serve
from .config import parse_args


def main() -> None:
    serve(parse_args())


if __name__ == "__main__":
    main()
